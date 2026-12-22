import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUsableStripeKey } from "@/integrations/stripe/client";
import { createClient } from "@/lib/supabase/server";
import { getConfig } from "@/server/config";
import { periodFigures } from "./money";
import { getActivePlan } from "./plan";
import { currentSubscription, deriveBillingState } from "./state";
import { countsAsPaid, isTerminalSubscriptionStatus, PAYMENT_COLUMNS, type BillingPlan, type BillingState, type RefundState } from "./types";

/**
 * What the Billing page reads. By default every tenant row is read with the signed-in user's client, so row level security
 * (owner only) decides what is visible, not this code. The plan row is platform configuration with no tenant data (the table
 * is readable by platform admins only), always read server side with the service client. A caller may pass another client
 * (the /setup page passes the service client for a manager, but only through loadBillingState, which reads subscription rows
 * only, scoped to the verified tenant id).
 */

/** When a failed payment stops being a grace period: the day it went past due plus the plan's grace days. */
export function graceEndsAt(pastDueSince: string | null, graceDays: number): string | null {
  if (!pastDueSince) return null;
  return new Date(Date.parse(pastDueSince) + graceDays * 86_400_000).toISOString();
}

export interface PlanView {
  monthlyCents: number;
  setupCents: number;
  allowanceMinutes: number;
  overageCentsPerMinute: number;
  overageMode: BillingPlan["overageMode"];
  alertThresholds: number[];
  rounding: BillingPlan["rounding"];
  cancelAfterRefund: boolean;
  trialDays: number;
}

export interface UsageView {
  periodStart: string;
  periodEnd: string;
  usedMinutes: number;
  allowanceMinutes: number;
  overageMinutes: number;
  /** Whole percent of the allowance used, capped for the bar at 100; the text still shows the real minutes. */
  percent: number;
}

export interface RefundView {
  state: RefundState;
  windowEndsAt: string;
  setupFeeCents: number | null;
  refundCents: number;
  holdReason: string | null;
  firstCallAt: string | null;
  movedAt: string | null;
}

export interface BillingPageData {
  /** The Stripe key is one this environment may use and the Price is set. False shows the disabled button with its reason. */
  connected: boolean;
  state: BillingState;
  /** A business with no plan, or whose only plan has finished (canceled), can start a new one. */
  canSubscribe: boolean;
  hasCustomer: boolean;
  periodEnd: string | null;
  graceEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  /** A first payment above $0 is on record; what tells a failed charge from a paid first payment in grace or paused. */
  firstPaymentRecorded: boolean;
  plan: PlanView;
  usage: UsageView | null;
  refund: RefundView | null;
}

function planView(plan: BillingPlan): PlanView {
  return {
    monthlyCents: plan.monthlyCents,
    setupCents: plan.setupCents,
    allowanceMinutes: plan.allowanceMinutes,
    overageCentsPerMinute: plan.overageCentsPerMinute,
    overageMode: plan.overageMode,
    alertThresholds: plan.alertThresholds,
    rounding: plan.rounding,
    cancelAfterRefund: plan.cancelAfterRefund,
    trialDays: plan.trialDays,
  };
}

/**
 * True only when the adapter would accept the key in this environment (a live key outside production is refused there, so
 * the page must not offer a button that can only answer "not configured") and the monthly Price is set.
 */
export function isBillingConnected(plan: BillingPlan, env: { STRIPE_SECRET_KEY?: string; APP_ENV: string }): boolean {
  return Boolean(env.STRIPE_SECRET_KEY) && isUsableStripeKey(env.STRIPE_SECRET_KEY as string, env.APP_ENV) && plan.monthlyPriceId !== null;
}

/** Subscribe is offered when there is no plan, or the current one is finished (Checkout allows a new one after a terminal one). */
export function canSubscribeNow(state: BillingState, currentStatus: string | null): boolean {
  return state === "none" || (currentStatus !== null && isTerminalSubscriptionStatus(currentStatus));
}

/** Whole percent used, from whole minutes; 0 when there is no allowance. */
export function usagePercent(usedMinutes: number, allowanceMinutes: number): number {
  if (allowanceMinutes <= 0) return 0;
  return Math.min(100, Math.floor((usedMinutes * 100) / allowanceMinutes));
}

type SubRow = { id: string; status: string; created_at: string; pause_collection: boolean; cancel_at_period_end: boolean; current_period_end: string | null; past_due_since: string | null };

/** Reads only this tenant's subscription rows and derives the state from them. */
async function readSubscriptionState(client: SupabaseClient, tenantId: string, plan: BillingPlan, now: Date) {
  const { data: subs, error: sError } = await client
    .from("billing_subscriptions")
    .select("id, status, pause_collection, cancel_at_period_end, current_period_end, past_due_since, created_at")
    .eq("tenant_id", tenantId);
  if (sError) throw new Error("billing read failed");
  // The subscription a business is judged by: a live one if any, else the newest finished one.
  const sub = currentSubscription((subs ?? []) as SubRow[]);
  const state = deriveBillingState(
    sub
      ? {
          status: sub.status,
          pauseCollection: Boolean(sub.pause_collection),
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          pastDueSince: sub.past_due_since,
        }
      : null,
    { graceDays: plan.graceDays, now },
  );
  // A subscription status never proves a payment: a trial that just ended is active for up to an hour before its first invoice is paid (Q99).
  let firstPaymentRecorded = false;
  if (state === "active" || state === "ending" || state === "grace" || state === "collection_paused") {
    const { data: paid, error: pError } = await client.from("billing_payments").select(PAYMENT_COLUMNS).eq("tenant_id", tenantId);
    if (pError) throw new Error("billing read failed");
    // A first payment refunded in full is no first payment (Q98); one row per subscription, so a few at most.
    firstPaymentRecorded = ((paid ?? []) as Parameters<typeof countsAsPaid>[0][]).some(countsAsPaid);
  }
  return { sub, state, firstPaymentRecorded };
}

/** The least a page needs to word a billing state: subscription rows only, no customer, usage, refund, payment or call rows. */
export async function loadBillingState(
  tenantId: string,
  deps: { client: SupabaseClient; plan?: BillingPlan; now?: Date },
): Promise<{ state: BillingState; firstPaymentRecorded: boolean; plan: PlanView }> {
  const plan = deps.plan ?? (await getActivePlan());
  const { state, firstPaymentRecorded } = await readSubscriptionState(deps.client, tenantId, plan, deps.now ?? new Date());
  return { state, firstPaymentRecorded, plan: planView(plan) };
}

export async function loadBillingPage(
  tenantId: string,
  deps: { client?: SupabaseClient; plan?: BillingPlan; now?: Date } = {},
): Promise<BillingPageData> {
  const client = deps.client ?? (await createClient());
  const plan = deps.plan ?? (await getActivePlan());
  const now = deps.now ?? new Date();

  const { data: customer, error: cError } = await client
    .from("billing_customers")
    .select("id")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (cError) throw new Error("billing read failed");

  const { sub, state, firstPaymentRecorded } = await readSubscriptionState(client, tenantId, plan, now);

  let usage: UsageView | null = null;
  if (sub && state !== "none") {
    const nowIso = now.toISOString();
    const { data: current, error: uError } = await client
      .from("usage_periods")
      .select("period_start, period_end, used_seconds, allowance_minutes, overage_cents_per_minute")
      .eq("subscription_id", sub.id)
      .lte("period_start", nowIso)
      .gt("period_end", nowIso)
      .maybeSingle();
    if (uError) throw new Error("billing read failed");
    if (current) {
      const f = periodFigures(Number(current.used_seconds), current.allowance_minutes as number, current.overage_cents_per_minute as number);
      usage = {
        periodStart: current.period_start as string,
        periodEnd: current.period_end as string,
        usedMinutes: f.usedMinutes,
        allowanceMinutes: current.allowance_minutes as number,
        overageMinutes: f.overageMinutes,
        percent: usagePercent(f.usedMinutes, current.allowance_minutes as number),
      };
    }
  }

  let refund: RefundView | null = null;
  const { data: row, error: rError } = await client
    .from("setup_fee_refunds")
    .select("state, window_ends_at, amount_cents, hold_reason, first_real_call_id, updated_at, payment_id")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (rError) throw new Error("billing read failed");
  if (row) {
    const { data: payment, error: pError } = await client
      .from("billing_payments")
      .select("setup_line_cents")
      .eq("id", row.payment_id as string)
      .maybeSingle();
    if (pError) throw new Error("billing read failed");
    let firstCallAt: string | null = null;
    if (row.state === "ended_live" && row.first_real_call_id) {
      const { data: call } = await client.from("calls").select("started_at").eq("id", row.first_real_call_id as string).maybeSingle();
      firstCallAt = (call?.started_at as string | null | undefined) ?? null;
    }
    refund = {
      state: row.state as RefundState,
      windowEndsAt: row.window_ends_at as string,
      setupFeeCents: (payment?.setup_line_cents as number | null | undefined) ?? null,
      refundCents: row.amount_cents as number,
      holdReason: (row.hold_reason as string | null | undefined) ?? null,
      firstCallAt,
      movedAt: row.updated_at as string,
    };
  }

  return {
    connected: isBillingConnected(plan, await getConfig()),
    state,
    canSubscribe: canSubscribeNow(state, sub?.status ?? null),
    hasCustomer: Boolean(customer),
    periodEnd: sub?.current_period_end ?? null,
    graceEndsAt: state === "grace" ? graceEndsAt(sub?.past_due_since ?? null, plan.graceDays) : null,
    cancelAtPeriodEnd: Boolean(sub?.cancel_at_period_end),
    firstPaymentRecorded,
    plan: planView(plan),
    usage,
    refund,
  };
}
