import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getStripeBilling } from "@/integrations/stripe/client";
import { createServiceClient } from "@/server/supabase-admin";
import {
  BillingPermanentError,
  createEventContext,
  ensureSetupItem,
  getBillingAlert,
  FIRST_PAYMENT_REASONS,
  recordFirstPaymentForInvoice,
  replayPaymentAlerts,
  syncRefunds,
  syncSubscription,
  type BillingAlert,
  type EventContext,
} from "./events";
import type { PlatformEmailSummary } from "./platform-alerts";

/**
 * The Stripe reconcile sweep (red team F1). A webhook can be lost outright: we ACK once the event is in the inbox, and a
 * dead row is never sent again. So per linked customer this lists subscriptions, the first invoice, refunds and a failed
 * renewal from Stripe and feeds them through the SAME handlers and RPCs the webhooks use, so a second apply is a no-op.
 * It also alerts on dead Stripe inbox rows and on a stalled billing job, and writes its own heartbeat.
 */

/**
 * How often each billing route is scheduled to run: pg_cron, migration 20261212110000_billing_job_schedules.sql
 * (the billing job every 15 minutes, the reconcile hourly).
 */
export const BILLING_RECONCILE_INTERVAL_MINUTES = 60;
export const BILLING_JOB_INTERVAL_MINUTES = 15;

export const STRIPE_PROVIDER = "stripe";
/** provider_sync_state scope of this route's heartbeat. */
export const RECONCILE_HEARTBEAT_SCOPE = "billing-reconcile-job";
/** provider_sync_state scope of jobs/billing's heartbeat (written by that route). */
export const BILLING_JOB_HEARTBEAT_SCOPE = "billing-job";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Dead inbox rows older than this are no longer raised (they were raised on every run since). */
const DEAD_ROW_WINDOW_MS = 7 * DAY_MS;
/** A subscription this new may simply be waiting for its webhook: no "first payment missing" alert yet. */
const FIRST_PAYMENT_GRACE_MS = HOUR_MS;
/** How long after a payment is recorded the sweep still raises its alerts again. */
const ALERT_REPAIR_WINDOW_MS = 7 * DAY_MS;
/** After a trial's end the first invoice is drafted, finalized and charged: three hours before it counts as missing. */
const TRIAL_FIRST_PAYMENT_GRACE_MS = 3 * HOUR_MS;

/** True when a job has not run for more than twice its interval (or has never run). */
export function isHeartbeatStale(lastRunAt: string | null, intervalMinutes: number, nowMs: number): boolean {
  if (!lastRunAt) return true;
  const last = Date.parse(lastRunAt);
  if (!Number.isFinite(last)) return true;
  return nowMs - last > 2 * intervalMinutes * 60_000;
}

// ---------------------------------------------------------------- store

export interface LinkedCustomer {
  tenant_id: string;
  stripe_customer_id: string;
}

export interface SubscriptionSummary {
  id: string;
  stripe_subscription_id: string;
  status: string;
  created_at: string;
  /** Start of the current period: after a trial this is the trial end, when the first charge is due. */
  current_period_start?: string | null;
  /** The first payment recorded for it, if any; `refund_state` and `hold_reason` are of its own setup fee row only. */
  payment: {
    id: string; invoice_id: string; currency: string; charge_id: string | null; payment_intent_id: string | null;
    created_at: string; setup_line_cents: number | null; refund_state: string | null; hold_reason: string | null;
  } | null;
}

export interface ReconcileStore {
  listCustomers(): Promise<LinkedCustomer[]>;
  /** Records a pass: last_run_at and a short result word. */
  putState(scope: string, state: { lastRunAt: string; lastResult: string }): Promise<void>;
  listSubscriptionSummaries(tenantId: string): Promise<SubscriptionSummary[]>;
  /** Dead Stripe inbox rows received since a time: ids only. */
  deadStripeRows(sinceIso: string): Promise<Array<{ id: number }>>;
  /** Last run of a job heartbeat, whatever provider wrote it. */
  heartbeatOf(scope: string): Promise<string | null>;
}

type Row = Record<string, unknown>;

export function createReconcileStore(db: SupabaseClient = createServiceClient()): ReconcileStore {
  return {
    async listCustomers() {
      const { data, error } = await db.from("billing_customers").select("tenant_id, stripe_customer_id");
      if (error) throw new Error("billing_read_failed");
      return (data ?? []) as LinkedCustomer[];
    },
    async putState(scope, state) {
      const { error } = await db.from("provider_sync_state").upsert(
        {
          provider: STRIPE_PROVIDER,
          scope,
          last_run_at: state.lastRunAt,
          last_result: state.lastResult,
        },
        { onConflict: "provider,scope" },
      );
      if (error) throw new Error("billing_write_failed");
    },
    async listSubscriptionSummaries(tenantId) {
      const { data: subs, error } = await db
        .from("billing_subscriptions")
        .select("id, stripe_subscription_id, status, created_at, current_period_start")
        .eq("tenant_id", tenantId);
      if (error) throw new Error("billing_read_failed");
      const { data: pays, error: payError } = await db
        .from("billing_payments")
        .select("id, subscription_id, stripe_invoice_id, currency, charge_id, payment_intent_id, created_at, setup_line_cents")
        .eq("tenant_id", tenantId);
      if (payError) throw new Error("billing_read_failed");
      const { data: d4, error: d4Error } = await db
        .from("setup_fee_refunds")
        .select("payment_id, state, hold_reason")
        .eq("tenant_id", tenantId);
      if (d4Error) throw new Error("billing_read_failed");
      return ((subs ?? []) as Row[]).map((s) => {
        const pay = ((pays ?? []) as Row[]).find((p) => p.subscription_id === s.id);
        const refund = pay ? ((d4 ?? []) as Row[]).find((r) => r.payment_id === pay.id) : undefined;
        return {
          id: String(s.id),
          stripe_subscription_id: String(s.stripe_subscription_id),
          status: String(s.status),
          created_at: String(s.created_at),
          current_period_start: (s.current_period_start as string | null) ?? null,
          payment: pay
            ? {
                id: String(pay.id),
                invoice_id: String(pay.stripe_invoice_id),
                currency: String(pay.currency),
                charge_id: (pay.charge_id as string | null) ?? null,
                payment_intent_id: (pay.payment_intent_id as string | null) ?? null,
                created_at: String(pay.created_at),
                setup_line_cents: (pay.setup_line_cents as number | null) ?? null,
                refund_state: refund ? String(refund.state) : null,
                hold_reason: (refund?.hold_reason as string | null) ?? null,
              }
            : null,
        };
      });
    },
    async deadStripeRows(sinceIso) {
      const { data, error } = await db
        .from("webhook_inbox")
        .select("id")
        .eq("provider", STRIPE_PROVIDER)
        .eq("state", "dead")
        .gte("received_at", sinceIso);
      if (error) throw new Error("billing_read_failed");
      return ((data ?? []) as Row[]).map((r) => ({ id: Number(r.id) }));
    },
    async heartbeatOf(scope) {
      const { data, error } = await db
        .from("provider_sync_state")
        .select("last_run_at")
        .eq("scope", scope)
        .order("last_run_at", { ascending: false, nullsFirst: false })
        .limit(1);
      if (error) throw new Error("billing_read_failed");
      const first = (data ?? [])[0] as Row | undefined;
      return first ? ((first.last_run_at as string | null) ?? null) : null;
    },
  };
}

// ---------------------------------------------------------------- the sweep

export interface ReconcileDeps {
  store: ReconcileStore;
  /** Null when Stripe keys are not set: the Stripe passes are skipped, the inbox and heartbeat checks still run. */
  event: EventContext | null;
  alert: BillingAlert;
  now: () => number;
}

export interface ReconcileResult {
  customers: number;
  /** Customers whose pass ended in an error (retried next run). */
  failed: number;
  firstPaymentsRecorded: number;
  deadRows: number;
  staleJob: boolean;
  /** Set when the route passed an emailer: the platform admin alerts mailed after the sweep. */
  platformEmail?: PlatformEmailSummary | { error: true };
  skipped?: "not_configured";
}

async function reconcileCustomer(
  deps: ReconcileDeps,
  event: EventContext,
  customer: LinkedCustomer,
  startedAt: number,
): Promise<{ recorded: number; failed: boolean }> {
  const { store } = deps;
  let recorded = 0;
  let failed = false;

  // 1. Subscriptions: every one Stripe lists goes through the same compare-and-set apply the webhooks use.
  const listed = await event.stripe.subscriptions.list({ customerId: customer.stripe_customer_id });
  for (const sub of listed) {
    try {
      await syncSubscription(event, sub.id);
    } catch (error) {
      // A permanent refusal for one subscription (for example a price that matches no plan) must not hide this customer's
      // other subscriptions, payments and refunds; the customer still counts as failed so the next run looks again.
      if (!(error instanceof BillingPermanentError)) throw error;
      failed = true;
    }
  }

  // 2. The first invoice: any subscription with no recorded payment is searched for a paid subscription_create invoice.
  const summaries = await store.listSubscriptionSummaries(customer.tenant_id);
  for (const sub of summaries) {
    if (sub.payment || sub.status === "incomplete" || sub.status === "incomplete_expired") continue;
    // A lost checkout.session.completed skipped the trial's setup item: make it now (a no-op when it exists, nothing at trial_days 0).
    if (sub.status === "trialing") {
      try {
        await ensureSetupItem(event, customer.tenant_id, customer.stripe_customer_id, sub.stripe_subscription_id);
      } catch (error) {
        if (!(error instanceof BillingPermanentError)) throw error;
        failed = true;
      }
    }
    const invoices = await event.stripe.invoices.list({
      customerId: customer.stripe_customer_id,
      subscriptionId: sub.stripe_subscription_id,
    });
    // No date filter: the search is one call per subscription with no payment recorded whatever its age, and a payment
    // made long before a late apply is recorded all the same (recording is idempotent per invoice).
    // Stripe lists newest first: the first payment is the OLDEST paid invoice above $0 (a trial's $0 invoice is not one).
    const created = Date.parse(sub.created_at);
    const due = Date.parse(sub.current_period_start ?? sub.created_at);
    const first = [...invoices].reverse().find((i) => FIRST_PAYMENT_REASONS.includes(i.billingReason ?? "") && i.status === "paid" && i.amountPaidCents > 0);
    if (first) {
      try {
        const result = await recordFirstPaymentForInvoice(event, first.id);
        if (result.outcome === "first_payment_recorded") recorded += 1;
      } catch (error) {
        // Same rule as the subscription loop: a refusal for one subscription must not hide the others or the refund step.
        if (!(error instanceof BillingPermanentError)) throw error;
        failed = true;
      }
    } else if (
      // past_due with no payment is a failed first charge (a trial's end): the owner is told by invoice.payment_failed, or by step 5.
      sub.status === "active" &&
      // The wait starts when the first charge was due: for a trial that is its end, not the day the card was saved.
      startedAt - Math.max(created, due) > (due > created ? TRIAL_FIRST_PAYMENT_GRACE_MS : FIRST_PAYMENT_GRACE_MS)
    ) {
      await event.alert("first_payment_missing", { tenant_id: customer.tenant_id, subscription_id: sub.id });
    }
  }

  // 3. Refunds: only where a setup fee refund is in flight, so a settled business costs no Stripe calls.
  for (const sub of summaries) {
    const pay = sub.payment;
    if (!pay || !pay.refund_state || !["approved", "submitted", "failed"].includes(pay.refund_state)) continue;
    if (!pay.charge_id && !pay.payment_intent_id) continue;
    await syncRefunds(event, { chargeId: pay.charge_id, paymentIntentId: pay.payment_intent_id, refundId: null });
  }

  // 4. A run that recorded a first payment may have died before its alerts: raise them again (the keys dedupe), for payments
  // recorded in the last 7 days. The payment's own setup fee row must still read as the payment left it, so a person's
  // decision raises no go-live alert: with no setup line that is only not_offered or held setup_line_missing. After the passes
  // above, so a failure here holds none of them up.
  for (const sub of summaries) {
    const pay = sub.payment;
    if (!pay || startedAt - Date.parse(pay.created_at) > ALERT_REPAIR_WINDOW_MS) continue;
    const state = pay.refund_state;
    const asLeft = !state || state === "not_offered" || (pay.setup_line_cents ? state === "eligible" || state === "held" : pay.hold_reason === "setup_line_missing");
    if (asLeft) await replayPaymentAlerts(event, customer.tenant_id, sub.stripe_subscription_id, pay);
  }

  // 5. A renewal that failed while the webhook was lost: the owner is told here, with the webhook's own key, so never twice.
  for (const sub of summaries) {
    if (sub.status !== "past_due") continue;
    const invoices = await event.stripe.invoices.list({ customerId: customer.stripe_customer_id, subscriptionId: sub.stripe_subscription_id });
    const open = invoices.find((i) => i.status === "open"); // newest first: an older one already reported must not hide it
    if (open) await event.alert("payment_failed", { tenant_id: customer.tenant_id, invoice_id: open.id });
  }
  return { recorded, failed };
}

export async function runBillingReconcile(
  partial: Partial<ReconcileDeps> & { emailPlatformAlerts?: () => Promise<PlatformEmailSummary> } = {},
): Promise<ReconcileResult> {
  const now = partial.now ?? Date.now;
  const alert = partial.alert ?? getBillingAlert();
  const store = partial.store ?? createReconcileStore();
  let event: EventContext | null = partial.event ?? null;
  if (!partial.event && (await getStripeBilling()).ok) event = await createEventContext({ now, alert });
  const deps: ReconcileDeps = { store, event, alert, now };

  const startedAt = now();
  const customers = await store.listCustomers();
  const result: ReconcileResult = {
    customers: customers.length,
    failed: 0,
    firstPaymentsRecorded: 0,
    deadRows: 0,
    staleJob: false,
    ...(event ? {} : { skipped: "not_configured" as const }),
  };

  if (event) {
    // Handlers raise their own alerts through the same function the sweep uses.
    for (const customer of customers) {
      try {
        const done = await reconcileCustomer(deps, event, customer, startedAt);
        result.firstPaymentsRecorded += done.recorded;
        if (done.failed) throw new Error("subscription_refused");
        await store.putState(customer.tenant_id, {
          lastRunAt: new Date(now()).toISOString(),
          lastResult: "ok",
        });
      } catch {
        // One business never stops the others; the next run looks at it again.
        result.failed += 1;
        await store
          .putState(customer.tenant_id, { lastRunAt: new Date(now()).toISOString(), lastResult: "error" })
          .catch(() => undefined);
      }
    }
  }

  // Any dead Stripe inbox row is raised the same day, and again each UTC day it stays dead inside the window. The day is in
  // the key because a redelivered dead event is requeued under the same inbox id and can die again: that is a new episode.
  const day = new Date(startedAt).toISOString().slice(0, 10);
  const dead = await store.deadStripeRows(new Date(startedAt - DEAD_ROW_WINDOW_MS).toISOString());
  result.deadRows = dead.length;
  // A failed alert save counts as a failed customer-sized error (the heartbeat says "partial") and the rest still run; the next run raises it again.
  const raise: BillingAlert = async (kind, ids) => {
    try {
      await alert(kind, ids);
    } catch {
      result.failed += 1;
    }
  };
  for (const row of dead) await raise("stripe_inbox_dead", { inbox_id: String(row.id), day });

  // The other billing route checks this one, and this one checks it. With nothing to bill there is nothing to stall.
  if (customers.length > 0) {
    const billingJob = await store.heartbeatOf(BILLING_JOB_HEARTBEAT_SCOPE);
    if (isHeartbeatStale(billingJob, BILLING_JOB_INTERVAL_MINUTES, startedAt)) {
      result.staleJob = true;
      // The stalled heartbeat's own timestamp names the episode: one alert per stall, and a stall in March is not swallowed
      // by the row from January. (A job that never ran is "never".)
      await raise("billing_job_stale", { job: BILLING_JOB_HEARTBEAT_SCOPE, last_run_at: billingJob ?? "never" });
    }
  }

  // billing_job_stale is raised here, so a dead billing job is only ever mailed from this run. A failure here never fails the sweep.
  if (partial.emailPlatformAlerts) {
    result.platformEmail = await partial.emailPlatformAlerts().catch(() => ({ error: true as const }));
  }
  const mailFailed = result.platformEmail !== undefined && ("error" in result.platformEmail || result.platformEmail.failed > 0);

  await store.putState(RECONCILE_HEARTBEAT_SCOPE, {
    lastRunAt: new Date(now()).toISOString(),
    lastResult: result.failed > 0 || mailFailed ? "partial" : event ? "ok" : "not_configured",
  });
  return result;
}
