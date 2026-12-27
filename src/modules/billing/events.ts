import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  StripeApiError,
  type StripeBilling,
  type StripeCharge,
  type StripeInvoice,
  type StripeInvoiceItem,
  type StripeInvoiceLine,
  type StripeSubscription,
} from "@/integrations/stripe/billing";
import { getStripeBilling } from "@/integrations/stripe/client";
import { createServiceClient } from "@/server/supabase-admin";
import { SETUP_PRICE_METADATA, setupPriceMatches } from "./checkout";
import { StripeInboxPayload } from "./ingest";
import { parsePlanRow } from "./plan";
import { deriveBillingState } from "./state";
import { PAYMENT_COLUMNS, SUBSCRIPTION_STATUSES, countsAsPaid, isTerminalSubscriptionStatus, type BillingPlan } from "./types";

/**
 * Handlers for the eleven Stripe event types. Each one treats the event as a TRIGGER: it re-fetches the object from
 * Stripe through the adapter, resolves the tenant ONLY from billing_customers, then calls the one SQL RPC that owns the
 * write (L-010, L-019). The inbox scrubs the payload after success, so nothing is lost by keeping only ids in it.
 * Derives nothing about money beyond reading Stripe's integer cents. Never logs payloads.
 */

// ---------------------------------------------------------------- errors and alerts

/** A failure that no retry can fix. process.ts turns it into its own PermanentError (the row goes dead, scrubbed). */
export class BillingPermanentError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "BillingPermanentError";
  }
}

export type BillingAlertKind =
  | "checkout_tenant_mismatch"
  | "duplicate_payment"
  | "unknown_plan"
  | "currency_mismatch"
  | "setup_fee_held"
  | "first_payment_missing"
  | "setup_line_missing"
  | "setup_item_late"
  | "payment_failed"
  | "billing_lapsed"
  | "refund_failed"
  | "setup_fee_refunded"
  | "dispute_opened"
  | "stripe_inbox_dead"
  | "billing_job_stale"
  | "new_business_paid";

/**
 * Raises an alert. The ids are ids only (tenant, invoice, subscription, inbox row), never names or amounts. Alerts are
 * idempotent per (kind, ids): a repeated call must not send a second message (the receiver dedupes).
 */
export type BillingAlert = (kind: BillingAlertKind, ids: Record<string, string>) => void | Promise<void>;

let configuredAlert: BillingAlert = () => undefined;

/** Wires the real notifier (S5-C, S4's private.notify). Until then alerts are a no-op. Called once at startup. */
export function setBillingAlert(alert: BillingAlert): void {
  configuredAlert = alert;
}

/** The configured alert (a no-op until setBillingAlert is called). */
export function getBillingAlert(): BillingAlert {
  return configuredAlert;
}

// ---------------------------------------------------------------- store (the only code that touches our tables)

export interface SubscriptionRef {
  id: string;
  stripe_subscription_id: string;
  status: string;
  past_due_since?: string | null;
}

export interface ApplySubscriptionArgs {
  customerId: string;
  subscriptionId: string;
  planCode: string;
  status: string;
  pauseCollection: boolean;
  cancelAtPeriodEnd: boolean;
  periodStart: string | null;
  periodEnd: string | null;
  canceledAt: string | null;
  /** The compare-and-set key (see syncSubscription). */
  updatedKey: string;
}

export interface FirstPaymentArgs {
  customerId: string;
  subscriptionId: string;
  invoiceId: string;
  paymentIntentId: string | null;
  chargeId: string | null;
  currency: string;
  setupLineCents: number | null;
  /** The setup line before discount and tax: the database compares it with the amount the Checkout recorded. */
  setupSubtotalCents: number | null;
  setupTaxCents: number;
  capturedCents: number;
  refundedCents: number;
  paidAt: string;
}

export interface RefundEventArgs {
  customerId: string;
  chargeId: string;
  refundId: string;
  status: string;
  chargeRefundedCents: number;
  rowId: string | null;
}

export interface OverageHold {
  id: string;
  overage_state: string;
}

/** The business's one setup fee (D4) row: what a replay of its first payment reads to rebuild that payment's alerts. */
export interface SetupFeeRow {
  id: string;
  state: string;
  holdReason: string | null;
  paymentId: string;
}

export interface BillingEventStore {
  tenantForCustomer(stripeCustomerId: string): Promise<string | null>;
  listSubscriptions(tenantId: string): Promise<SubscriptionRef[]>;
  planCodeForPrices(priceIds: string[]): Promise<string | null>;
  planForSubscription(stripeSubscriptionId: string): Promise<BillingPlan | null>;
  /** The setup cents the business's latest Checkout sent (0 = none, or no Checkout recorded): what the trial's setup item is owed from. */
  checkoutSetupCents(tenantId: string): Promise<number>;
  /** True when a payment of this subscription row still counts as paid (not refunded in full). A failed read throws. */
  hasCountedPayment(subscriptionRowId: string): Promise<boolean>;
  applySubscription(args: ApplySubscriptionArgs): Promise<{ applied: boolean; reason?: string }>;
  recordFirstPayment(args: FirstPaymentArgs): Promise<{
    recorded: boolean;
    reason?: string;
    /** The payment's id, also answered for a duplicate. */
    paymentId?: string;
    d4?: string;
    d4Id?: string;
    d4State?: string;
    d4HoldReason?: string;
  }>;
  /** The business's setup fee row, or null when it has none. Throws `billing_read_failed`: a replay must not guess. */
  setupFeeRow(tenantId: string): Promise<SetupFeeRow | null>;
  recordRefundEvent(args: RefundEventArgs): Promise<{ applied: boolean; reason?: string; d4Id?: string; d4State?: string }>;
  holdForDispute(customerId: string, chargeId: string): Promise<{ applied: boolean; held: boolean; reason?: string }>;
  /** Closed periods of one subscription whose overage waits for a charge. */
  periodsAwaitingOverage(subscriptionRowId: string): Promise<OverageHold[]>;
  overageToFinalReview(periodId: string, from: string): Promise<boolean>;
}

type Row = Record<string, unknown>;

function rpcFailure(error: { code?: string }): never {
  // 22023 invalid input, 23503 unknown plan, 23505 another tenant's row, 23514 a check: no retry can fix these.
  if (error.code === "22023" || error.code === "23503" || error.code === "23505" || error.code === "23514") {
    throw new BillingPermanentError(`billing_rpc_rejected_${error.code}`);
  }
  throw new Error("billing_rpc_failed");
}

function rowOf(data: unknown): Row {
  return data && typeof data === "object" ? (data as Row) : {};
}

export function createBillingEventStore(db: SupabaseClient = createServiceClient()): BillingEventStore {
  return {
    async tenantForCustomer(stripeCustomerId) {
      const { data, error } = await db
        .from("billing_customers")
        .select("tenant_id")
        .eq("stripe_customer_id", stripeCustomerId)
        .maybeSingle();
      if (error) throw new Error("billing_read_failed");
      return data ? String((data as Row).tenant_id) : null;
    },
    async listSubscriptions(tenantId) {
      const { data, error } = await db
        .from("billing_subscriptions")
        .select("id, stripe_subscription_id, status, past_due_since")
        .eq("tenant_id", tenantId);
      if (error) throw new Error("billing_read_failed");
      return (data ?? []) as SubscriptionRef[];
    },
    async planCodeForPrices(priceIds) {
      if (priceIds.length === 0) return null;
      const { data, error } = await db.from("billing_plans").select("code").in("monthly_price_id", priceIds).limit(1);
      if (error) throw new Error("billing_read_failed");
      const first = (data ?? [])[0] as Row | undefined;
      return first ? String(first.code) : null;
    },
    async planForSubscription(stripeSubscriptionId) {
      const { data: sub, error } = await db
        .from("billing_subscriptions")
        .select("plan_code")
        .eq("stripe_subscription_id", stripeSubscriptionId)
        .maybeSingle();
      if (error) throw new Error("billing_read_failed");
      if (!sub) return null;
      const { data: plan, error: planError } = await db
        .from("billing_plans")
        .select("*")
        .eq("code", (sub as Row).plan_code as string)
        .maybeSingle();
      if (planError) throw new Error("billing_read_failed");
      if (!plan) return null;
      try {
        return parsePlanRow(plan);
      } catch {
        throw new BillingPermanentError("plan_row_invalid");
      }
    },
    async checkoutSetupCents(tenantId) {
      const { data, error } = await db.from("billing_customers").select("checkout_setup_cents").eq("tenant_id", tenantId).maybeSingle();
      if (error) throw new Error("billing_read_failed");
      return Number((data as Row | null)?.checkout_setup_cents ?? 0);
    },
    async hasCountedPayment(subscriptionRowId) {
      const { data, error } = await db.from("billing_payments").select(PAYMENT_COLUMNS).eq("subscription_id", subscriptionRowId);
      if (error) throw new Error("billing_read_failed");
      return ((data ?? []) as Parameters<typeof countsAsPaid>[0][]).some(countsAsPaid);
    },
    async applySubscription(a) {
      const { data, error } = await db.rpc("billing_apply_subscription", {
        p_stripe_customer_id: a.customerId,
        p_stripe_subscription_id: a.subscriptionId,
        p_plan_code: a.planCode,
        p_status: a.status,
        p_pause_collection: a.pauseCollection,
        p_cancel_at_period_end: a.cancelAtPeriodEnd,
        p_current_period_start: a.periodStart,
        p_current_period_end: a.periodEnd,
        p_canceled_at: a.canceledAt,
        p_stripe_updated_at: a.updatedKey,
      });
      if (error) rpcFailure(error);
      const r = rowOf(data);
      return { applied: r.applied === true, ...(typeof r.reason === "string" ? { reason: r.reason } : {}) };
    },
    async recordFirstPayment(a) {
      const { data, error } = await db.rpc("billing_record_first_payment", {
        p_stripe_customer_id: a.customerId,
        p_stripe_subscription_id: a.subscriptionId,
        p_stripe_invoice_id: a.invoiceId,
        p_payment_intent_id: a.paymentIntentId,
        p_charge_id: a.chargeId,
        p_currency: a.currency,
        p_setup_line_cents: a.setupLineCents,
        p_setup_tax_cents: a.setupTaxCents,
        p_amount_captured_cents: a.capturedCents,
        p_amount_refunded_cents: a.refundedCents,
        p_paid_at: a.paidAt,
        p_setup_subtotal_cents: a.setupSubtotalCents,
      });
      if (error) rpcFailure(error);
      const r = rowOf(data);
      return {
        recorded: r.recorded === true,
        ...(typeof r.reason === "string" ? { reason: r.reason } : {}),
        ...(typeof r.payment_id === "string" ? { paymentId: r.payment_id } : {}),
        ...(typeof r.d4 === "string" ? { d4: r.d4 } : {}),
        ...(typeof r.d4_id === "string" ? { d4Id: r.d4_id } : {}),
        ...(typeof r.d4_state === "string" ? { d4State: r.d4_state } : {}),
        ...(typeof r.d4_hold_reason === "string" ? { d4HoldReason: r.d4_hold_reason } : {}),
      };
    },
    async setupFeeRow(tenantId) {
      const { data, error } = await db
        .from("setup_fee_refunds")
        .select("id, state, hold_reason, payment_id")
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (error) throw new Error("billing_read_failed");
      if (!data) return null;
      const r = data as Row;
      return { id: String(r.id), state: String(r.state), holdReason: typeof r.hold_reason === "string" ? r.hold_reason : null, paymentId: String(r.payment_id) };
    },
    async recordRefundEvent(a) {
      const { data, error } = await db.rpc("billing_record_refund_event", {
        p_stripe_customer_id: a.customerId,
        p_stripe_charge_id: a.chargeId,
        p_stripe_refund_id: a.refundId,
        p_refund_status: a.status,
        p_charge_refunded_cents: a.chargeRefundedCents,
        p_row_id: a.rowId,
      });
      if (error) rpcFailure(error);
      const r = rowOf(data);
      return {
        applied: r.applied === true,
        ...(typeof r.reason === "string" ? { reason: r.reason } : {}),
        ...(typeof r.d4_id === "string" ? { d4Id: r.d4_id } : {}),
        ...(typeof r.d4_state === "string" ? { d4State: r.d4_state } : {}),
      };
    },
    async holdForDispute(customerId, chargeId) {
      const { data, error } = await db.rpc("billing_hold_for_dispute", {
        p_stripe_customer_id: customerId,
        p_stripe_charge_id: chargeId,
      });
      if (error) rpcFailure(error);
      const r = rowOf(data);
      return {
        applied: r.applied === true,
        held: r.held === true,
        ...(typeof r.reason === "string" ? { reason: r.reason } : {}),
      };
    },
    async periodsAwaitingOverage(subscriptionRowId) {
      const { data, error } = await db
        .from("usage_periods")
        .select("id, overage_state")
        .eq("subscription_id", subscriptionRowId)
        .in("overage_state", ["billing", "awaiting_approval"]);
      if (error) throw new Error("billing_read_failed");
      return (data ?? []) as OverageHold[];
    },
    async overageToFinalReview(periodId, from) {
      const { data, error } = await db.rpc("overage_transition", {
        p_period_id: periodId,
        p_from: from,
        p_to: "final_review",
      });
      if (error) rpcFailure(error);
      return data === true;
    },
  };
}

// ---------------------------------------------------------------- context

export interface EventDeps {
  stripe: StripeBilling;
  store: BillingEventStore;
  alert: BillingAlert;
  /** Epoch milliseconds. */
  now: () => number;
}

export interface EventContext extends EventDeps {
  alert: BillingAlert;
}

export interface HandlerResult {
  /** The tenant the event belonged to, resolved from billing_customers; null for an event that is not ours. */
  tenantId: string | null;
  outcome: string;
}

/** Fills the defaults: the real adapter, our database, the configured alert (a failed save throws, so the row is retried), the clock. */
export async function createEventContext(partial: Partial<EventDeps> = {}): Promise<EventContext> {
  let stripe = partial.stripe;
  if (!stripe) {
    const available = await getStripeBilling();
    // Transient on purpose: with keys set later the retry succeeds.
    if (!available.ok) throw new Error("stripe_not_configured");
    stripe = available.stripe;
  }
  return {
    stripe,
    store: partial.store ?? createBillingEventStore(),
    alert: partial.alert ?? configuredAlert,
    now: partial.now ?? Date.now,
  };
}

/** A Stripe call that says "no such object" cannot be fixed by a retry; every other Stripe failure is retried. */
async function fetched<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof StripeApiError && error.status === 404) throw new BillingPermanentError("stripe_not_found");
    throw error;
  }
}

function iso(unixSeconds: number | null): string | null {
  return unixSeconds === null ? null : new Date(unixSeconds * 1000).toISOString();
}

// ---------------------------------------------------------------- subscriptions

/**
 * Re-fetches one subscription and applies it. The compare-and-set key is the time taken just BEFORE the fetch, not
 * event.created: whichever apply fetched later carries the later key and wins, so a late event never overwrites newer
 * state with older, and a reconcile pass can never be beaten by an event it has already seen.
 */
export async function syncSubscription(ctx: EventContext, subscriptionId: string): Promise<HandlerResult> {
  const fetchStartedAt = ctx.now();
  const sub: StripeSubscription = await fetched(() => ctx.stripe.subscriptions.retrieve(subscriptionId));
  if (!(SUBSCRIPTION_STATUSES as readonly string[]).includes(sub.status)) {
    throw new BillingPermanentError("subscription_status_unknown");
  }
  const tenantId = await ctx.store.tenantForCustomer(sub.customerId);
  // A customer we never linked is not a oiee customer (the dashboard may hold others): nothing to do.
  if (!tenantId) return { tenantId: null, outcome: "unknown_customer" };

  const planCode = await ctx.store.planCodeForPrices(sub.priceIds);
  if (!planCode) {
    // The prices are part of the key: the same subscription moved to another unknown price is a new problem.
    await ctx.alert("unknown_plan", { tenant_id: tenantId, subscription_id: sub.id, price_ids: [...sub.priceIds].sort().join("+") });
    throw new BillingPermanentError("unknown_plan");
  }

  const hasPeriod =
    sub.currentPeriodStart !== null && sub.currentPeriodEnd !== null && sub.currentPeriodEnd > sub.currentPeriodStart;
  const result = await ctx.store.applySubscription({
    customerId: sub.customerId,
    subscriptionId: sub.id,
    planCode,
    status: sub.status,
    pauseCollection: sub.pauseCollection,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    periodStart: hasPeriod ? iso(sub.currentPeriodStart) : null,
    periodEnd: hasPeriod ? iso(sub.currentPeriodEnd) : null,
    canceledAt: iso(sub.canceledAt),
    updatedKey: new Date(fetchStartedAt).toISOString(),
  });
  if (!result.applied && result.reason === "unknown_customer") return { tenantId: null, outcome: "unknown_customer" };
  // A second live subscription for the same business is never activated: the database refuses it under the tenant lock
  // (billing_apply_subscription), and a person decides what to do with the alert. Nothing is canceled or refunded here.
  if (!result.applied && result.reason === "duplicate_payment") {
    await ctx.alert("duplicate_payment", { tenant_id: tenantId, subscription_id: sub.id });
    return { tenantId, outcome: "duplicate_payment" };
  }

  // Stripe bills pending items on the final invoice of a subscription that ends with its period, so the setup fee is taken
  // off as soon as the trial is set to end (Q142). Kept after all: ensureSetupItem makes it again on the next sweep.
  if (result.applied && endsWithTrial(sub)) await deletePendingSetupItems(ctx, sub.customerId, sub.id);

  // Lapse: unpaid or canceled. (The grace clock running out is time-driven: jobs/billing runLapseAlerts raises that one.)
  const state = deriveBillingState(
    {
      status: sub.status,
      pauseCollection: sub.pauseCollection,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      pastDueSince: null,
    },
    { graceDays: 0, now: ctx.now() },
  );
  // A business that still holds another live subscription has not lapsed (an admin canceled a duplicate): say nothing.
  const subs = state === "lapsed" ? await ctx.store.listSubscriptions(tenantId) : [];
  const holdsAnother = subs.some((s) => s.stripe_subscription_id !== sub.id && !isTerminalSubscriptionStatus(s.status));
  if (result.applied && state === "lapsed" && !holdsAnother) {
    // One notice per spell of non-payment: the key is the one the billing job uses (lapseAlertKey), built from the spell's
    // start the ledger keeps. A subscription that pays again and lapses later has a new start, so a new alert; a repeat
    // delivery is not. Canceled straight from active has no start: it is named by when it ended. No start and not canceled
    // means a newer webhook already cleared the spell (the business paid): nothing to say.
    const row = subs.find((s) => s.stripe_subscription_id === sub.id);
    const spell: Record<string, string> | null = row?.past_due_since
      ? { subscription_row_id: row.id, past_due_since: row.past_due_since }
      : sub.status === "canceled"
        ? { episode: `canceled_${sub.canceledAt ?? "none"}` }
        : null;
    if (spell) await ctx.alert("billing_lapsed", { tenant_id: tenantId, subscription_id: sub.id, ...spell });
  }
  return { tenantId, outcome: result.applied ? "applied" : (result.reason ?? "not_applied") };
}

/**
 * The subscription was deleted: our own pending overage invoice items for it are deleted and the periods that waited for
 * a charge go to final_review, where a platform admin decides. Never an automatic charge, and never left on the customer
 * for a later re-subscription invoice (red team F3). An item already attached to an invoice is left alone: the sweep
 * follows that invoice.
 */
export async function cleanUpOverageAfterCancel(
  ctx: EventContext,
  tenantId: string,
  stripeSubscriptionId: string,
  customerId: string,
): Promise<number> {
  const subs = await ctx.store.listSubscriptions(tenantId);
  const row = subs.find((s) => s.stripe_subscription_id === stripeSubscriptionId);
  if (!row) return 0;
  const periods = await ctx.store.periodsAwaitingOverage(row.id);
  if (periods.length === 0) return 0;

  const items = await ctx.stripe.invoiceItems.list({ customerId });
  let moved = 0;
  for (const period of periods) {
    // The period id travels in the item metadata; matched on the value, so the key name is not load-bearing.
    const ours = items.filter((i) => Object.values(i.metadata).includes(period.id));
    if (ours.some((i) => i.invoiceId !== null)) continue;
    for (const item of ours) await ctx.stripe.invoiceItems.delete(item.id);
    if (await ctx.store.overageToFinalReview(period.id, period.overage_state)) moved += 1;
  }
  return moved;
}

// ---------------------------------------------------------------- trial setup item

/** Metadata on the trial's setup item: the value is the Stripe subscription it belongs to. */
const SETUP_ITEM_KEY = "setup_for_subscription";
/** Under this long left in the trial, the trial-end invoice may already be drafted and a new item would land on month 2. */
const SETUP_ITEM_MIN_LEAD_MS = 3 * 60 * 60_000;

/** Canceled during the trial: it ends with the trial and nothing may be charged. */
function endsWithTrial(sub: StripeSubscription): boolean {
  return sub.status === "trialing" && sub.cancelAtPeriodEnd;
}

/** Deletes this subscription's setup items that are on no invoice yet; returns all of its setup items, as listed before. */
async function deletePendingSetupItems(ctx: EventContext, customerId: string, subscriptionId: string): Promise<StripeInvoiceItem[]> {
  const mine = (await ctx.stripe.invoiceItems.list({ customerId })).filter((i) => i.metadata[SETUP_ITEM_KEY] === subscriptionId);
  for (const item of mine) if (item.invoiceId === null) await ctx.stripe.invoiceItems.delete(item.id);
  return mine;
}

/**
 * A trial Checkout sends the monthly line only (Stripe would put a one-time Price on the $0 first invoice). The setup fee
 * therefore rides on the trial-end invoice as a subscription item, made once here (Q99). Items are read back by our own
 * metadata, so a redelivery, a retry after the idempotency key expired and a concurrent run all find the first one.
 * Too late (trial nearly over, or no longer trialing): nothing is created and staff are told, never a charge on month 2.
 * Only for a subscription our Checkout made (Q130): one made by hand in Stripe is charged nothing.
 * Only the amount the Checkout recorded is ever charged (Q119): a plan row whose setup Price no longer equals it creates
 * nothing and tells staff; a later run makes the item if the Price is put back while the trial still runs.
 */
export async function ensureSetupItem(ctx: EventContext, tenantId: string, customerId: string, subscriptionId: string): Promise<string> {
  const sub = await fetched(() => ctx.stripe.subscriptions.retrieve(subscriptionId));
  if (sub.customerId !== customerId) throw new BillingPermanentError("subscription_customer_mismatch");
  const plan = await ctx.store.planForSubscription(sub.id);
  if (!plan) throw new Error("subscription_not_applied");
  // Owed by what this business's Checkout recorded (set from hasPaymentHistory), never by the plan alone.
  const owed = await ctx.store.checkoutSetupCents(tenantId);
  if (owed <= 0) return "no_setup_fee";
  // No trial on this subscription (trial_days 0): nothing to add and nothing late.
  if (sub.trialEnd == null) return "no_trial";
  // The recorded cents are the business's, not this subscription's: only our Checkout's own subscription owes them.
  if (!sub.metadata?.[SETUP_PRICE_METADATA]) return "not_from_checkout";
  // Set to end with the trial: nothing will be charged (Q142).
  if (endsWithTrial(sub)) return "ends_with_trial";

  // Every item, pending or already invoiced: one that was billed already means this is a late redelivery, not a gap.
  const items = await ctx.stripe.invoiceItems.list({ customerId });
  if (items.some((i) => i.metadata[SETUP_ITEM_KEY] === sub.id)) return "setup_item_exists";

  const early = sub.status === "trialing" && sub.trialEnd * 1000 - ctx.now() > SETUP_ITEM_MIN_LEAD_MS;
  if (!early) {
    await ctx.alert("setup_item_late", { tenant_id: tenantId, subscription_id: sub.id });
    return "setup_item_late";
  }
  // A Stripe Price's amount and currency cannot be edited, so what is checked here is what gets billed.
  const price = plan.setupPriceId ? await ctx.stripe.prices.retrieve(plan.setupPriceId) : null;
  if (!price || !setupPriceMatches(price, { ...plan, setupCents: owed })) {
    // The reason keeps this alert's key apart from a plain late one.
    await ctx.alert("setup_item_late", { tenant_id: tenantId, subscription_id: sub.id, reason: "price_mismatch" });
    return "setup_price_mismatch";
  }
  const params = { customerId, subscriptionId: sub.id, priceId: price.id, metadata: { [SETUP_ITEM_KEY]: sub.id } };
  let item = await ctx.stripe.invoiceItems.createForPrice(params, { idempotencyKey: `setupitem:${sub.id}` });
  // A replayed answer can name an item a cancel deleted since (Q142): ask again under a key made from that item's id, which
  // every run at the same time shares. Each turn follows one deleted item, so it ends at a live or a new one.
  while (item.replayed && !(await ctx.stripe.invoiceItems.list({ customerId })).some((i) => i.id === item.id)) {
    item = await ctx.stripe.invoiceItems.createForPrice(params, { idempotencyKey: `setupitem:${sub.id}:${item.id}` });
  }
  return "setup_item_created";
}

/**
 * A trial deleted with no counted payment leaves no setup fee that could be paid later (a returning business is charged the
 * setup fee again). Reads every item (pending or billed) by our metadata: a pending one is deleted; one on a draft invoice
 * is deleted; one on an open or uncollectible invoice of this subscription has that invoice voided. Safe to run again: a void invoice is skipped. A paid
 * subscription is left alone.
 */
async function cleanUpSetupItemAfterCancel(ctx: EventContext, tenantId: string, customerId: string, subscriptionId: string): Promise<void> {
  const mine = await deletePendingSetupItems(ctx, customerId, subscriptionId);
  const billed = mine.filter((i) => i.invoiceId !== null);
  if (billed.length === 0) return;
  const row = (await ctx.store.listSubscriptions(tenantId)).find((r) => r.stripe_subscription_id === subscriptionId);
  if (!row || (await ctx.store.hasCountedPayment(row.id))) return;
  for (const item of billed) {
    const invoice = await ctx.stripe.invoices.retrieve(item.invoiceId as string);
    // Another subscription's invoice (the item moved, or a mismatch) is never ours to void.
    if (invoice.subscriptionId !== subscriptionId) continue;
    if (invoice.status === "open" || invoice.status === "uncollectible") await ctx.stripe.invoices.void(invoice.id);
    else if (invoice.status === "draft") await ctx.stripe.invoiceItems.delete(item.id);
  }
}

// ---------------------------------------------------------------- first payment

/**
 * The setup line's amount after discount and its tax, from the raw line fields the adapter exposes.
 *
 * Uses `subtotalCents - discountCents`, NOT `amountCents`. The contract register (Stripe, invoice line amount versus
 * discount and tax) says subtotal is "before discounts and taxes" and that whether `amount` is already after discounts is
 * UNVERIFIED. Subtracting the line's own discount_amounts from the documented pre-discount figure gives the same answer
 * whichever way `amount` behaves. The refund is this figure plus the line's tax, so it can never exceed what the buyer
 * paid for the line; the caller also refuses a total above the invoice's amount paid.
 */
export function setupLineFigures(line: StripeInvoiceLine): { lineCents: number; taxCents: number } {
  return {
    lineCents: Math.max(0, line.subtotalCents - line.discountCents),
    taxCents: Math.max(0, line.taxCents),
  };
}

async function chargeForPayment(
  ctx: EventContext,
  payment: { paymentIntentId: string | null; chargeId: string | null } | undefined,
): Promise<StripeCharge | null> {
  if (!payment) return null;
  if (payment.chargeId) return fetched(() => ctx.stripe.charges.retrieve(payment.chargeId as string));
  if (payment.paymentIntentId) {
    const charges = await fetched(() => ctx.stripe.charges.listForPaymentIntent(payment.paymentIntentId as string));
    return charges.find((c) => c.amountCapturedCents > 0) ?? charges[0] ?? null;
  }
  return null;
}

/** Invoice reasons that can carry the first real charge: sign-up, a trial ending (new period), staff ending a trial early. */
export const FIRST_PAYMENT_REASONS: readonly string[] = ["subscription_create", "subscription_cycle", "subscription_update"];

/**
 * The invoice line that is this customer's setup fee, recognised by what they agreed to, never by amount (Q129): the
 * setup Price our Checkout put on the subscription; else the line made from our trial's setup item (its Price is the plan's
 * of the day the item was made); else the plan's setup Price of today (a Checkout from before the metadata).
 */
async function findSetupLine(ctx: EventContext, invoice: StripeInvoice, customerId: string, plan: BillingPlan): Promise<StripeInvoiceLine | undefined> {
  const priced = (priceId: string | null | undefined) => (priceId ? invoice.lines.find((l) => l.priceId === priceId) : undefined);
  const agreed = priced(invoice.subscriptionMetadata?.[SETUP_PRICE_METADATA]);
  if (agreed) return agreed;
  if (invoice.lines.some((l) => l.invoiceItemId)) {
    const items = await ctx.stripe.invoiceItems.list({ customerId });
    const ours = new Set(items.filter((i) => i.metadata[SETUP_ITEM_KEY] === invoice.subscriptionId).map((i) => i.id));
    const line = invoice.lines.find((l) => l.invoiceItemId && ours.has(l.invoiceItemId));
    if (line) return line;
  }
  return priced(plan.setupPriceId);
}

/** Records the first payment of a subscription from its invoice. Safe to call any number of times (the RPC dedupes). */
export async function recordFirstPaymentForInvoice(ctx: EventContext, invoiceId: string): Promise<HandlerResult> {
  const invoice: StripeInvoice = await fetched(() => ctx.stripe.invoices.retrieve(invoiceId, { expandPayments: true }));
  const tenantId = invoice.customerId ? await ctx.store.tenantForCustomer(invoice.customerId) : null;
  if (!tenantId || !invoice.customerId) return { tenantId: null, outcome: "unknown_customer" };
  if (!FIRST_PAYMENT_REASONS.includes(invoice.billingReason ?? "")) return { tenantId, outcome: "not_first_invoice" };
  // The event said paid; the object says otherwise. Retry later rather than book a payment that did not happen.
  if (invoice.status !== "paid") throw new Error("invoice_not_paid");
  // A $0 invoice (a trial) is not a payment: no row, no alert; the real charge comes on a later invoice.
  if (invoice.amountPaidCents <= 0) return { tenantId, outcome: "no_charge_yet" };
  if (!invoice.subscriptionId) throw new BillingPermanentError("invoice_without_subscription");
  if (invoice.paidAt === null) throw new Error("invoice_paid_at_missing");

  // invoice.paid can arrive before customer.subscription.created: make sure the subscription row exists first.
  const synced = await syncSubscription(ctx, invoice.subscriptionId);
  if (synced.outcome === "duplicate_payment") return synced;

  const plan = await ctx.store.planForSubscription(invoice.subscriptionId);
  if (!plan) throw new Error("subscription_not_applied");

  const setupLine = await findSetupLine(ctx, invoice, invoice.customerId, plan);
  let setupLineCents: number | null = null;
  let setupTaxCents = 0;
  if (setupLine) {
    const figures = setupLineFigures(setupLine);
    // A refund of more than the invoice collected is impossible: treat the line as not found (a held row, an alert).
    if (figures.lineCents + figures.taxCents <= invoice.amountPaidCents) {
      setupLineCents = figures.lineCents;
      setupTaxCents = figures.taxCents;
    }
  }

  const payments = invoice.payments ?? [];
  const payment = payments.find((p) => p.status === "paid") ?? payments[0];
  const charge = await chargeForPayment(ctx, payment);
  if (charge && charge.customerId && charge.customerId !== invoice.customerId) {
    throw new BillingPermanentError("charge_customer_mismatch");
  }
  const capturedCents = charge ? charge.amountCapturedCents : invoice.amountPaidCents;
  const refundedCents = charge ? Math.min(charge.amountRefundedCents, capturedCents) : 0;
  const chargeId = charge?.id ?? payment?.chargeId ?? null;

  const result = await ctx.store.recordFirstPayment({
    customerId: invoice.customerId,
    subscriptionId: invoice.subscriptionId,
    invoiceId: invoice.id,
    paymentIntentId: payment?.paymentIntentId ?? charge?.paymentIntentId ?? null,
    chargeId,
    currency: invoice.currency,
    setupLineCents,
    setupSubtotalCents: setupLine?.subtotalCents ?? null,
    setupTaxCents,
    capturedCents,
    refundedCents,
    paidAt: new Date(invoice.paidAt * 1000).toISOString(),
  });

  if (!result.recorded) {
    if (result.reason === "unknown_subscription") throw new Error("subscription_not_applied");
    // The invoice is paid above $0 but its charge reads $0 (not captured yet): retry, never drop a real payment.
    if (result.reason === "zero_amount") throw new Error("first_payment_charge_not_captured");
    if (result.reason === "duplicate") {
      // Recorded by an earlier run that may have died before its alerts: raise them again from our own rows. The keys are
      // the same, so a replay that did not need it adds no second message. Any doubt throws, so the row is retried.
      if (!result.paymentId) throw new Error("first_payment_duplicate_without_id");
      await raisePaymentAlerts(ctx, tenantId, invoice.id, await replayFacts(ctx, tenantId, invoice.currency, plan.currency, result.paymentId));
      await markEarlyDispute(ctx, invoice.customerId, chargeId);
      return { tenantId, outcome: "duplicate" };
    }
    return { tenantId, outcome: result.reason ?? "not_recorded" };
  }
  const held = result.d4 === "created" && result.d4State === "held" ? { d4Id: result.d4Id, lineMissing: result.d4HoldReason === "setup_line_missing" } : null;
  await raisePaymentAlerts(ctx, tenantId, invoice.id, { currencyMismatch: result.d4 === "none" && result.reason === "currency_mismatch", held });
  await markEarlyDispute(ctx, invoice.customerId, chargeId);
  return { tenantId, outcome: "first_payment_recorded" };
}

/**
 * Q144: a dispute handled before the payment row existed found nothing to mark. Asked AFTER the save, so a dispute is either
 * in Stripe's list by now or its event finds the row. After the alerts too, so a failure here loses none of them. The webhook row is
 * retried, the hourly sweep is not: stepSubmit (refund.ts) asks Stripe again before money leaves.
 */
async function markEarlyDispute(ctx: EventContext, customerId: string, chargeId: string | null): Promise<void> {
  if (chargeId && (await ctx.stripe.charges.hasDispute(chargeId))) await ctx.store.holdForDispute(customerId, chargeId);
}

/** What a recorded first payment tells staff: a currency problem, a held setup fee (and why), else just that it was paid. */
interface PaymentAlertFacts {
  currencyMismatch: boolean;
  held: { d4Id: string | undefined; lineMissing: boolean } | null;
}

/** The one alert block of a first payment, for the run that recorded it and for any replay. Alert keys are stable per ids. */
async function raisePaymentAlerts(ctx: EventContext, tenantId: string, invoiceId: string, facts: PaymentAlertFacts): Promise<void> {
  if (facts.currencyMismatch) {
    await ctx.alert("currency_mismatch", { tenant_id: tenantId, invoice_id: invoiceId });
  } else if (facts.held) {
    await ctx.alert("setup_fee_held", { tenant_id: tenantId, invoice_id: invoiceId, ...(facts.held.d4Id ? { d4_id: facts.held.d4Id } : {}) });
  }
  // Every first payment, self-created or not: staff connect the number after it. Raised after the money alerts so a
  // failure here cannot lose them. One key per business, so a replay adds none.
  // Checkout promised a setup fee and the invoice carries none: staff must not connect a number on this charge.
  await ctx.alert(facts.held?.lineMissing ? "setup_line_missing" : "new_business_paid", { tenant_id: tenantId });
}

/**
 * The facts of an already recorded first payment, from our own rows as they are now (a hold released since raises
 * `new_business_paid` and no `setup_fee_held`). The database wrote either this payment's setup fee row, an earlier one's
 * (the business already had its row), or none because the currencies differed; anything else is unknown and throws.
 */
async function replayFacts(ctx: EventContext, tenantId: string, invoiceCurrency: string, planCurrency: string, paymentId: string): Promise<PaymentAlertFacts> {
  const row = await ctx.store.setupFeeRow(tenantId);
  if (!row) {
    if (invoiceCurrency.toLowerCase() === planCurrency.toLowerCase()) throw new Error("first_payment_state_unknown");
    return { currencyMismatch: true, held: null };
  }
  const heldNow = row.paymentId === paymentId && row.state === "held" && (row.holdReason === "setup_mismatch" || row.holdReason === "setup_line_missing");
  return { currencyMismatch: false, held: heldNow ? { d4Id: row.id, lineMissing: row.holdReason === "setup_line_missing" } : null };
}

/** The sweep's repair: the alerts of a payment recorded earlier, from our own rows. The keys dedupe, so this is repeatable. */
export async function replayPaymentAlerts(ctx: EventContext, tenantId: string, subscriptionId: string, payment: { id: string; invoice_id: string; currency: string }): Promise<void> {
  const plan = await ctx.store.planForSubscription(subscriptionId);
  if (!plan) throw new Error("subscription_not_applied");
  await raisePaymentAlerts(ctx, tenantId, payment.invoice_id, await replayFacts(ctx, tenantId, payment.currency, plan.currency, payment.id));
}

// ---------------------------------------------------------------- refunds and disputes

const REFUND_STATUSES = ["pending", "requires_action", "succeeded", "failed", "canceled"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Re-fetches the charge and its refunds and feeds each through billing_record_refund_event. With a refundId only that
 * refund is used; without one (charge.refunded, reconcile) every refund on the PaymentIntent is.
 */
export async function syncRefunds(
  ctx: EventContext,
  input: { chargeId: string | null; paymentIntentId: string | null; refundId: string | null },
): Promise<HandlerResult> {
  let charge: StripeCharge | null = null;
  if (input.chargeId) charge = await fetched(() => ctx.stripe.charges.retrieve(input.chargeId as string));
  else if (input.paymentIntentId) {
    const list = await fetched(() => ctx.stripe.charges.listForPaymentIntent(input.paymentIntentId as string));
    charge = list.find((c) => c.amountCapturedCents > 0) ?? list[0] ?? null;
  }
  if (!charge) throw new BillingPermanentError("charge_missing");
  if (!charge.customerId) return { tenantId: null, outcome: "no_customer" };
  const tenantId = await ctx.store.tenantForCustomer(charge.customerId);
  if (!tenantId) return { tenantId: null, outcome: "unknown_customer" };
  const paymentIntentId = charge.paymentIntentId ?? input.paymentIntentId;
  if (!paymentIntentId) return { tenantId, outcome: "no_payment_intent" };

  const refunds = await ctx.stripe.refunds.list({ paymentIntentId });
  const targets = input.refundId ? refunds.filter((r) => r.id === input.refundId) : refunds;
  // The event named a refund Stripe does not list yet: retry.
  if (input.refundId && targets.length === 0) throw new Error("refund_not_listed");

  let outcome = "no_refunds";
  for (const refund of targets) {
    const status = refund.status ?? "pending";
    if (!(REFUND_STATUSES as readonly string[]).includes(status)) throw new BillingPermanentError("refund_status_unknown");
    const rowMeta = refund.metadata.refund_row_id;
    const result = await ctx.store.recordRefundEvent({
      customerId: charge.customerId,
      chargeId: charge.id,
      refundId: refund.id,
      status,
      chargeRefundedCents: charge.amountRefundedCents,
      rowId: rowMeta && UUID.test(rowMeta) ? rowMeta : null,
    });
    outcome = result.applied ? "refund_recorded" : (result.reason ?? "not_applied");
    if (result.applied && result.d4Id) {
      // The Stripe refund id is in the key: a retried refund R2 that fails is a new alert, not R1's again.
      const ids = { tenant_id: tenantId, d4_id: result.d4Id, refund_id: refund.id };
      if (result.d4State === "failed" && (status === "failed" || status === "canceled")) {
        await ctx.alert("refund_failed", ids);
      } else if (result.d4State === "succeeded" && status === "succeeded") {
        await ctx.alert("setup_fee_refunded", ids);
      }
    }
  }
  return { tenantId, outcome };
}

/**
 * Marks and holds what the disputed charge paid for, then tells a person whatever the database found (Q141): a renewal
 * charge has no payment row, a dispute can arrive before the first payment is saved, and a charge we cannot place still
 * has Stripe's answer deadline. An early dispute is marked when the first payment is saved (markEarlyDispute, Q144).
 */
async function holdForDispute(ctx: EventContext, chargeId: string, disputeId: string): Promise<HandlerResult> {
  const charge = await fetched(() => ctx.stripe.charges.retrieve(chargeId));
  const tenantId = charge.customerId ? await ctx.store.tenantForCustomer(charge.customerId) : null;
  const result = charge.customerId && tenantId ? await ctx.store.holdForDispute(charge.customerId, charge.id) : null;
  await ctx.alert("dispute_opened", { ...(tenantId ? { tenant_id: tenantId } : {}), charge_id: charge.id, dispute_id: disputeId });
  if (!result) return { tenantId: null, outcome: charge.customerId ? "unknown_customer" : "no_customer" };
  return { tenantId, outcome: result.applied ? (result.held ? "held" : "disputed") : (result.reason ?? "not_applied") };
}

// ---------------------------------------------------------------- one entry point

async function checkoutCompleted(ctx: EventContext, p: StripeInboxPayload): Promise<HandlerResult> {
  if (!p.customer_id) return { tenantId: null, outcome: "no_customer" };
  const tenantId = await ctx.store.tenantForCustomer(p.customer_id);
  if (!tenantId) return { tenantId: null, outcome: "unknown_customer" };
  // The tenant is the one billing_customers names. What Checkout carried must agree, or nothing is written.
  if (p.client_reference_id !== tenantId) {
    await ctx.alert("checkout_tenant_mismatch", { tenant_id: tenantId, session_id: p.object_id });
    throw new BillingPermanentError("client_reference_mismatch");
  }
  // A trial Checkout completes with nothing to pay yet: Stripe says no_payment_required, and the subscription is trialing.
  const trial = p.payment_status === "no_payment_required";
  if ((p.payment_status !== "paid" && !trial) || !p.subscription_id) return { tenantId, outcome: "not_paid_yet" };
  // syncSubscription refuses a second live subscription, returns "duplicate_payment" and raises the alert itself.
  const synced = await syncSubscription(ctx, p.subscription_id);
  // A stale apply (a newer webhook won) still needs its item, so only a refused second subscription skips it.
  if (trial && synced.tenantId && synced.outcome !== "duplicate_payment") await ensureSetupItem(ctx, tenantId, p.customer_id, p.subscription_id);
  return { tenantId, outcome: synced.outcome };
}

async function invoicePaymentFailed(ctx: EventContext, p: StripeInboxPayload): Promise<HandlerResult> {
  const invoice = await fetched(() => ctx.stripe.invoices.retrieve(p.object_id));
  const tenantId = invoice.customerId ? await ctx.store.tenantForCustomer(invoice.customerId) : null;
  if (!tenantId) return { tenantId: null, outcome: "unknown_customer" };
  if (!invoice.subscriptionId) return { tenantId, outcome: "not_a_subscription_invoice" };
  await syncSubscription(ctx, invoice.subscriptionId);
  // A stale event for an invoice that has since been paid raises nothing.
  if (invoice.status === "paid") return { tenantId, outcome: "already_paid" };
  await ctx.alert("payment_failed", { tenant_id: tenantId, invoice_id: invoice.id });
  return { tenantId, outcome: "payment_failed" };
}

/**
 * Applies one inbox row. Returns the tenant it belonged to (for inbox_complete), or null for an event that is not ours.
 * Throws BillingPermanentError when no retry can help, any other Error when a retry might.
 */
export async function handleStripeInboxRow(
  row: { event_type?: string; payload: unknown },
  deps?: Partial<EventDeps>,
): Promise<string | null> {
  const parsed = StripeInboxPayload.safeParse(row.payload);
  if (!parsed.success) throw new BillingPermanentError("payload_schema_mismatch");
  const p = parsed.data;
  const ctx = await createEventContext(deps);

  let result: HandlerResult;
  switch (p.event_type) {
    case "checkout.session.completed":
      result = await checkoutCompleted(ctx, p);
      break;
    case "customer.subscription.created":
    case "customer.subscription.updated":
      result = await syncSubscription(ctx, p.object_id);
      break;
    case "customer.subscription.deleted": {
      result = await syncSubscription(ctx, p.object_id);
      if (result.tenantId && p.customer_id) {
        await cleanUpOverageAfterCancel(ctx, result.tenantId, p.object_id, p.customer_id);
        await cleanUpSetupItemAfterCancel(ctx, result.tenantId, p.customer_id, p.object_id);
      }
      break;
    }
    case "invoice.paid":
      result = await recordFirstPaymentForInvoice(ctx, p.object_id);
      break;
    case "invoice.payment_failed":
      result = await invoicePaymentFailed(ctx, p);
      break;
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      result = await syncRefunds(ctx, { chargeId: p.charge_id, paymentIntentId: p.payment_intent_id, refundId: p.object_id });
      break;
    case "charge.refunded":
      result = await syncRefunds(ctx, { chargeId: p.object_id, paymentIntentId: p.payment_intent_id, refundId: null });
      break;
    case "charge.dispute.created":
      if (!p.charge_id) throw new BillingPermanentError("dispute_without_charge");
      result = await holdForDispute(ctx, p.charge_id, p.object_id);
      break;
  }
  return result.tenantId;
}
