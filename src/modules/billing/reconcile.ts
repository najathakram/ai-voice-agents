import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getStripeBilling } from "@/integrations/stripe/client";
import { createServiceClient } from "@/server/supabase-admin";
import {
  BillingPermanentError,
  createEventContext,
  getBillingAlert,
  recordFirstPaymentForInvoice,
  safeAlert,
  syncRefunds,
  syncSubscription,
  type BillingAlert,
  type EventContext,
} from "./events";

/**
 * The Stripe reconcile sweep (red team F1). A webhook can be lost outright: we ACK once the event is in the inbox, and a
 * dead row is never sent again. So per linked customer this lists subscriptions, the first invoice and refunds from
 * Stripe and feeds them through the SAME handlers and RPCs the webhooks use, so a second apply is a no-op. It also alerts
 * on dead Stripe inbox rows and on a stalled billing job, and writes its own heartbeat.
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
/** An invoice search starts this long before the cursor, so a lagging list cannot hide a payment. */
const CURSOR_OVERLAP_MS = DAY_MS;
/** Dead inbox rows older than this are no longer raised (they were raised on every run since). */
const DEAD_ROW_WINDOW_MS = 7 * DAY_MS;
/** A subscription this new may simply be waiting for its webhook: no "first payment missing" alert yet. */
const FIRST_PAYMENT_GRACE_MS = HOUR_MS;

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
  /** The first payment recorded for it, if any. */
  payment: { charge_id: string | null; payment_intent_id: string | null; refund_state: string | null } | null;
}

export interface ReconcileStore {
  listCustomers(): Promise<LinkedCustomer[]>;
  getCursor(scope: string): Promise<{ cursorAt: string | null; lastRunAt: string | null } | null>;
  /** Records a pass: cursor (only when given), last_run_at and a short result word. */
  putState(scope: string, state: { cursorAt?: string; lastRunAt: string; lastResult: string }): Promise<void>;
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
    async getCursor(scope) {
      const { data, error } = await db
        .from("provider_sync_state")
        .select("cursor_at, last_run_at")
        .eq("provider", STRIPE_PROVIDER)
        .eq("scope", scope)
        .maybeSingle();
      if (error) throw new Error("billing_read_failed");
      if (!data) return null;
      const r = data as Row;
      return { cursorAt: (r.cursor_at as string | null) ?? null, lastRunAt: (r.last_run_at as string | null) ?? null };
    },
    async putState(scope, state) {
      const { error } = await db.from("provider_sync_state").upsert(
        {
          provider: STRIPE_PROVIDER,
          scope,
          ...(state.cursorAt ? { cursor_at: state.cursorAt } : {}),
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
        .select("id, stripe_subscription_id, status, created_at")
        .eq("tenant_id", tenantId);
      if (error) throw new Error("billing_read_failed");
      const { data: pays, error: payError } = await db
        .from("billing_payments")
        .select("id, subscription_id, charge_id, payment_intent_id")
        .eq("tenant_id", tenantId);
      if (payError) throw new Error("billing_read_failed");
      const { data: d4, error: d4Error } = await db
        .from("setup_fee_refunds")
        .select("payment_id, state")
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
          payment: pay
            ? {
                charge_id: (pay.charge_id as string | null) ?? null,
                payment_intent_id: (pay.payment_intent_id as string | null) ?? null,
                refund_state: refund ? String(refund.state) : null,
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
  skipped?: "not_configured";
}

async function reconcileCustomer(
  deps: ReconcileDeps,
  event: EventContext,
  customer: LinkedCustomer,
  startedAt: number,
): Promise<{ recorded: number; failed: boolean }> {
  const { store } = deps;
  const state = await store.getCursor(customer.tenant_id);
  const cursorMs = state?.cursorAt ? Date.parse(state.cursorAt) : NaN;
  const paidSince = Number.isFinite(cursorMs) ? cursorMs - CURSOR_OVERLAP_MS : null;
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
    const invoices = await event.stripe.invoices.list({
      customerId: customer.stripe_customer_id,
      subscriptionId: sub.stripe_subscription_id,
    });
    const first = invoices.find(
      (i) =>
        i.billingReason === "subscription_create" &&
        i.status === "paid" &&
        (paidSince === null || i.paidAt === null || i.paidAt * 1000 >= paidSince),
    );
    if (first) {
      const result = await recordFirstPaymentForInvoice(event, first.id);
      if (result.outcome === "first_payment_recorded") recorded += 1;
    } else if (
      (sub.status === "active" || sub.status === "past_due") &&
      startedAt - Date.parse(sub.created_at) > FIRST_PAYMENT_GRACE_MS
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
  return { recorded, failed };
}

export async function runBillingReconcile(partial: Partial<ReconcileDeps> = {}): Promise<ReconcileResult> {
  const now = partial.now ?? Date.now;
  const alert = safeAlert(partial.alert ?? getBillingAlert());
  const store = partial.store ?? createReconcileStore();
  let event: EventContext | null = partial.event ?? null;
  if (!partial.event && getStripeBilling().ok) event = createEventContext({ now, alert });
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
          cursorAt: new Date(startedAt).toISOString(),
          lastRunAt: new Date(now()).toISOString(),
          lastResult: "ok",
        });
      } catch {
        // One business never stops the others; its cursor stays put so the next run covers the same span.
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
  for (const row of dead) await alert("stripe_inbox_dead", { inbox_id: String(row.id), day });

  // The other billing route checks this one, and this one checks it. With nothing to bill there is nothing to stall.
  if (customers.length > 0) {
    const billingJob = await store.heartbeatOf(BILLING_JOB_HEARTBEAT_SCOPE);
    if (isHeartbeatStale(billingJob, BILLING_JOB_INTERVAL_MINUTES, startedAt)) {
      result.staleJob = true;
      // The stalled heartbeat's own timestamp names the episode: one alert per stall, and a stall in March is not swallowed
      // by the row from January. (A job that never ran is "never".)
      await alert("billing_job_stale", { job: BILLING_JOB_HEARTBEAT_SCOPE, last_run_at: billingJob ?? "never" });
    }
  }

  await store.putState(RECONCILE_HEARTBEAT_SCOPE, {
    lastRunAt: new Date(now()).toISOString(),
    lastResult: result.failed > 0 ? "partial" : "ok",
  });
  return result;
}
