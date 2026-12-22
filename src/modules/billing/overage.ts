import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { StripeBilling, StripeInvoiceItem } from "@/integrations/stripe/billing";
import { createServiceClient } from "@/server/supabase-admin";
import { overageItemDescription } from "./copy";
import { periodFigures } from "./money";
import type { BillingNotifier } from "./notifier";
import { isTerminalSubscriptionStatus, type BillingPlan, type OverageState } from "./types";

/**
 * Overage, in arrears (decision: Overage). When a period is over and its settle time has passed, the job closes it
 * (a closed period never changes) and acts on the plan's overage_mode: off -> not_charged, review -> awaiting_approval
 * (a platform admin approves), auto -> billing. Billing creates ONE pending invoice item per period, keyed
 * `overage:<period id>` with the same id in its metadata, after looking for one by that metadata first (L-027: a begun
 * write with no recorded outcome is unknown, so look it up before writing again). Stripe attaches the item to the next
 * invoice; the job follows that invoice to billed or void. Every figure comes from money.ts and the SQL re-checks it.
 */

export interface OveragePeriod {
  id: string;
  tenantId: string;
  periodStart: string;
  periodEnd: string;
  usedSeconds: number;
  allowanceMinutes: number;
  overageCentsPerMinute: number;
  overageMinutes: number | null;
  overageCents: number | null;
  overageState: OverageState;
  stripeInvoiceItemId: string | null;
  stripeInvoiceId: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  subscriptionStatus: string | null;
}

export interface OverageStore {
  /**
   * Open periods whose end is at or before `nowIso`. The settle time is the SQL's call, from the period's own plan: a period
   * that has not settled answers not_settled and is asked again next run.
   */
  listClosable(nowIso: string): Promise<OveragePeriod[]>;
  listInStates(states: readonly OverageState[]): Promise<OveragePeriod[]>;
  closePeriod(
    tenantId: string,
    periodId: string,
    overageMinutes: number,
    overageCents: number,
  ): Promise<{ closed: boolean; state: OverageState | null }>;
  transition(
    periodId: string,
    from: OverageState,
    to: OverageState,
    ids?: { invoiceItemId?: string | null; invoiceId?: string | null },
  ): Promise<boolean>;
}

const PERIOD_COLUMNS =
  "id, tenant_id, subscription_id, period_start, period_end, used_seconds, allowance_minutes, overage_cents_per_minute, overage_minutes, overage_cents, overage_state, stripe_invoice_item_id, stripe_invoice_id";

interface PeriodRow {
  id: string;
  tenant_id: string;
  subscription_id: string;
  period_start: string;
  period_end: string;
  used_seconds: number | string;
  allowance_minutes: number;
  overage_cents_per_minute: number;
  overage_minutes: number | null;
  overage_cents: number | null;
  overage_state: OverageState;
  stripe_invoice_item_id: string | null;
  stripe_invoice_id: string | null;
}

export function createOverageStore(client: SupabaseClient = createServiceClient()): OverageStore {
  async function hydrate(rows: PeriodRow[]): Promise<OveragePeriod[]> {
    if (rows.length === 0) return [];
    const subIds = [...new Set(rows.map((r) => r.subscription_id))];
    const { data: subs, error } = await client
      .from("billing_subscriptions")
      .select("id, customer_id, stripe_subscription_id, status")
      .in("id", subIds);
    if (error) throw new Error("billing read failed");
    const customerIds = [...new Set((subs ?? []).map((s) => (s as { customer_id: string }).customer_id))];
    const { data: customers, error: cError } = await client
      .from("billing_customers")
      .select("id, stripe_customer_id")
      .in("id", customerIds);
    if (cError) throw new Error("billing read failed");
    const customerById = new Map((customers ?? []).map((c) => [(c as { id: string }).id, (c as { stripe_customer_id: string }).stripe_customer_id]));
    const subById = new Map(
      (subs ?? []).map((s) => {
        const row = s as { id: string; customer_id: string; stripe_subscription_id: string; status: string };
        return [row.id, { ...row, stripeCustomerId: customerById.get(row.customer_id) ?? null }] as const;
      }),
    );
    return rows.map((r) => {
      const sub = subById.get(r.subscription_id);
      return {
        id: r.id,
        tenantId: r.tenant_id,
        periodStart: r.period_start,
        periodEnd: r.period_end,
        usedSeconds: Number(r.used_seconds),
        allowanceMinutes: r.allowance_minutes,
        overageCentsPerMinute: r.overage_cents_per_minute,
        overageMinutes: r.overage_minutes,
        overageCents: r.overage_cents,
        overageState: r.overage_state,
        stripeInvoiceItemId: r.stripe_invoice_item_id,
        stripeInvoiceId: r.stripe_invoice_id,
        stripeCustomerId: sub?.stripeCustomerId ?? null,
        stripeSubscriptionId: sub?.stripe_subscription_id ?? null,
        subscriptionStatus: sub?.status ?? null,
      };
    });
  }

  return {
    async listClosable(nowIso) {
      const { data, error } = await client
        .from("usage_periods")
        .select(PERIOD_COLUMNS)
        .is("closed_at", null)
        .lte("period_end", nowIso)
        .order("period_end")
        .limit(200);
      if (error) throw new Error("billing read failed");
      return hydrate((data ?? []) as PeriodRow[]);
    },
    async listInStates(states) {
      const { data, error } = await client
        .from("usage_periods")
        .select(PERIOD_COLUMNS)
        .in("overage_state", [...states])
        .order("period_end")
        .limit(200);
      if (error) throw new Error("billing read failed");
      return hydrate((data ?? []) as PeriodRow[]);
    },
    async closePeriod(tenantId, periodId, overageMinutes, overageCents) {
      const { data, error } = await client.rpc("usage_close_period", {
        p_tenant_id: tenantId,
        p_period_id: periodId,
        p_overage_minutes: overageMinutes,
        p_overage_cents: overageCents,
        // Null: the SQL derives the closing state from the period's own plan and the subscription, and returns it.
        p_next_state: null,
      });
      if (error) throw new Error("billing write failed");
      const answer = data as { closed?: boolean; state?: string } | null;
      return { closed: answer?.closed === true, state: answer?.closed === true ? ((answer.state ?? null) as OverageState | null) : null };
    },
    async transition(periodId, from, to, ids) {
      const { data, error } = await client.rpc("overage_transition", {
        p_period_id: periodId,
        p_from: from,
        p_to: to,
        p_invoice_item_id: ids?.invoiceItemId ?? null,
        p_invoice_id: ids?.invoiceId ?? null,
      });
      if (error) throw new Error("billing write failed");
      return data === true;
    },
  };
}

export interface OverageDeps {
  store: OverageStore;
  /** Null when Stripe is not configured: the steps that need Stripe are skipped, closing still runs. */
  stripe: StripeBilling | null;
  plan: BillingPlan;
  notifier: BillingNotifier;
  now: Date;
}

export interface OverageSummary {
  closed: number;
  notCharged: number;
  awaitingApproval: number;
  billing: number;
  itemsCreated: number;
  itemsAdopted: number;
  billed: number;
  voided: number;
  finalReview: number;
  errors: number;
  skippedNoStripe: boolean;
}

export function emptyOverageSummary(): OverageSummary {
  return {
    closed: 0,
    notCharged: 0,
    awaitingApproval: 0,
    billing: 0,
    itemsCreated: 0,
    itemsAdopted: 0,
    billed: 0,
    voided: 0,
    finalReview: 0,
    errors: 0,
    skippedNoStripe: false,
  };
}

/** The metadata that ties an invoice item to our period row. */
export const OVERAGE_METADATA_KEY = "period_id";

/**
 * Closes every period that is over. The figures are recomputed here from the period's own snapshot and re-checked by the SQL.
 * The closing state (overage_mode of the period's plan, a finished subscription going to a person, the settle time) is the
 * SQL's decision and comes back in the answer, so a plan switch never leaves an old period stuck (red review, m1).
 */
export async function closeDuePeriods(deps: OverageDeps, summary: OverageSummary): Promise<void> {
  const due = await deps.store.listClosable(deps.now.toISOString());
  for (const p of due) {
    try {
      const figures = periodFigures(p.usedSeconds, p.allowanceMinutes, p.overageCentsPerMinute);
      const answer = await deps.store.closePeriod(p.tenantId, p.id, figures.overageMinutes, figures.overageCents);
      if (!answer.closed) continue;
      summary.closed += 1;
      if (answer.state === "not_charged") summary.notCharged += 1;
      else if (answer.state === "awaiting_approval") summary.awaitingApproval += 1;
      else if (answer.state === "billing") summary.billing += 1;
    } catch {
      summary.errors += 1;
    }
  }
}

function metadataMatches(item: StripeInvoiceItem, periodId: string): boolean {
  return item.metadata[OVERAGE_METADATA_KEY] === periodId;
}

/** Items on one customer, listed once per run (all of them, attached or not: an attached item is still ours). */
function itemLister(stripe: StripeBilling) {
  const cache = new Map<string, Promise<StripeInvoiceItem[]>>();
  return (customerId: string) => {
    let hit = cache.get(customerId);
    if (!hit) {
      hit = stripe.invoiceItems.list({ customerId });
      cache.set(customerId, hit);
    }
    return hit;
  };
}

/** Creates (or adopts) the one invoice item of each period that is in "billing". */
export async function createOverageItems(deps: OverageDeps, summary: OverageSummary): Promise<void> {
  if (!deps.stripe) {
    summary.skippedNoStripe = true;
    return;
  }
  // The plan's switch is also a stop: with overage off, nothing new is sent to Stripe.
  if (deps.plan.overageMode === "off") return;
  const stripe = deps.stripe;
  const listItems = itemLister(stripe);
  const periods = await deps.store.listInStates(["billing"]);
  for (const p of periods) {
    if (p.stripeInvoiceItemId !== null) continue;
    try {
      if (!p.stripeCustomerId || !p.stripeSubscriptionId || !p.overageCents || p.overageCents <= 0) continue;
      if (p.subscriptionStatus !== null && isTerminalSubscriptionStatus(p.subscriptionStatus)) continue; // the sweep handles it
      const existing = (await listItems(p.stripeCustomerId)).find((i) => metadataMatches(i, p.id));
      if (existing) {
        if (existing.amountCents !== p.overageCents || existing.currency !== deps.plan.currency) {
          // Someone changed an item we own: money disagrees with our ledger, so a person looks.
          if (await deps.store.transition(p.id, "billing", "final_review")) summary.finalReview += 1;
          continue;
        }
        await deps.store.transition(p.id, "billing", "billing", {
          invoiceItemId: existing.id,
          invoiceId: existing.invoiceId,
        });
        summary.itemsAdopted += 1;
        continue;
      }
      const created = await stripe.invoiceItems.create(
        {
          customerId: p.stripeCustomerId,
          subscriptionId: p.stripeSubscriptionId,
          amountCents: p.overageCents,
          currency: deps.plan.currency,
          description: overageItemDescription({
            overageMinutes: p.overageMinutes ?? 0,
            periodStartIso: p.periodStart,
            periodEndIso: p.periodEnd,
          }),
          metadata: { [OVERAGE_METADATA_KEY]: p.id, tenant_id: p.tenantId },
        },
        { idempotencyKey: `overage:${p.id}` },
      );
      await deps.store.transition(p.id, "billing", "billing", {
        invoiceItemId: created.id,
        invoiceId: created.invoiceId,
      });
      summary.itemsCreated += 1;
    } catch {
      summary.errors += 1;
    }
  }
}

/** Follows each item's invoice: paid -> billed; void or uncollectible -> void plus an alert; anything else waits. */
export async function followOverageInvoices(deps: OverageDeps, summary: OverageSummary): Promise<void> {
  if (!deps.stripe) {
    summary.skippedNoStripe = true;
    return;
  }
  const stripe = deps.stripe;
  const listItems = itemLister(stripe);
  const periods = await deps.store.listInStates(["billing"]);
  for (const p of periods) {
    if (p.stripeInvoiceItemId === null || !p.stripeCustomerId) continue;
    try {
      let invoiceId = p.stripeInvoiceId;
      if (invoiceId === null) {
        const item = (await listItems(p.stripeCustomerId)).find((i) => i.id === p.stripeInvoiceItemId);
        if (!item) {
          // The item is gone from Stripe and was never attached: it will never be billed. A person decides.
          if (await deps.store.transition(p.id, "billing", "final_review")) summary.finalReview += 1;
          continue;
        }
        if (item.invoiceId === null) continue; // still pending: Stripe attaches it to the next invoice
        invoiceId = item.invoiceId;
        await deps.store.transition(p.id, "billing", "billing", { invoiceId });
      }
      const invoice = await stripe.invoices.retrieve(invoiceId);
      if (invoice.status === "paid") {
        if (await deps.store.transition(p.id, "billing", "billed")) summary.billed += 1;
      } else if (invoice.status === "void" || invoice.status === "uncollectible") {
        // Tell first: the period stays in "billing" until the alert is saved, so a failed save is retried next run (Q100). Same dedupe key each time.
        const told = await deps.notifier.notify({
          kind: "overage_not_billed",
          tenantId: p.tenantId,
          subjectId: p.id,
          dedupeKey: `overage_not_billed:${p.id}`,
        });
        if (told === "not_stored") throw new Error("overage_alert_failed");
        if (await deps.store.transition(p.id, "billing", "void")) summary.voided += 1;
      }
    } catch {
      summary.errors += 1;
    }
  }
}

/**
 * A subscription that ended: our unattached pending items are deleted and the period goes to final_review for a person.
 * An item already attached to an invoice is left to the invoice (its status settles it).
 */
export async function sweepEndedSubscriptions(deps: OverageDeps, summary: OverageSummary): Promise<void> {
  if (!deps.stripe) {
    summary.skippedNoStripe = true;
    return;
  }
  const stripe = deps.stripe;
  const listItems = itemLister(stripe);
  const periods = await deps.store.listInStates(["billing", "awaiting_approval"]);
  for (const p of periods) {
    if (p.subscriptionStatus === null || !isTerminalSubscriptionStatus(p.subscriptionStatus)) continue;
    try {
      if (p.stripeCustomerId) {
        const ours = (await listItems(p.stripeCustomerId)).filter((i) => metadataMatches(i, p.id));
        if (ours.some((i) => i.invoiceId !== null)) continue; // billed on an invoice already: follow it instead
        for (const item of ours) await stripe.invoiceItems.delete(item.id);
      } else if (p.stripeInvoiceItemId !== null) {
        continue; // cannot look it up without the customer: leave it for a person, change nothing
      }
      if (await deps.store.transition(p.id, p.overageState, "final_review")) summary.finalReview += 1;
    } catch {
      summary.errors += 1;
    }
  }
}

/** The whole overage step of the job, in order. A step that throws is counted and does not stop the next one. */
export async function runOverage(deps: OverageDeps): Promise<OverageSummary> {
  const summary = emptyOverageSummary();
  for (const step of [closeDuePeriods, sweepEndedSubscriptions, createOverageItems, followOverageInvoices]) {
    try {
      await step(deps, summary);
    } catch {
      summary.errors += 1;
    }
  }
  return summary;
}
