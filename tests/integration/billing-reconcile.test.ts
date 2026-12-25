/**
 * S5-B integration: the Stripe reconcile sweep and the job heartbeats, against the LOCAL Supabase stack. Written for CI
 * (not run on the laptop). Stripe is the STRICT FAKE; no network, no keys, test data only.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StripeCharge, StripeInvoice, StripeSubscription } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";
import { createEventContext, type BillingAlertKind } from "@/modules/billing/events";
import {
  BILLING_JOB_HEARTBEAT_SCOPE,
  RECONCILE_HEARTBEAT_SCOPE,
  createReconcileStore,
  runBillingReconcile,
  type ReconcileStore,
} from "@/modules/billing/reconcile";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const run = randomUUID().slice(0, 8);
const monthlyPrice = `price_m_${run}`;
const setupPrice = `price_s_${run}`;
const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
const nowSec = () => Math.floor(Date.now() / 1000);

let tenant: SyntheticTenant;
let originalPlan: { monthly_price_id: string | null; setup_price_id: string | null; code: string };
let setupCents = 0;
let monthlyCents = 0;
let heartbeatBefore: Record<string, unknown> | null = null;

/**
 * The real store, sweeping only this test's business. The shared test database keeps other tests' linked customers (a
 * tenant with billing audit rows cannot be deleted: audit_log refuses DELETE), and the sweep visits every customer (L-008).
 */
function scopedStore(tenantId: string): ReconcileStore {
  const store = createReconcileStore(db);
  return { ...store, listCustomers: async () => (await store.listCustomers()).filter((c) => c.tenant_id === tenantId) };
}

const alerts: Array<{ kind: BillingAlertKind; ids: Record<string, string> }> = [];
const alert = (kind: BillingAlertKind, ids: Record<string, string>) => {
  alerts.push({ kind, ids });
};

beforeAll(async () => {
  const { data, error } = await db.from("billing_plans").select("*").eq("active", true).single();
  expect(error).toBeNull();
  originalPlan = { monthly_price_id: data.monthly_price_id, setup_price_id: data.setup_price_id, code: data.code };
  setupCents = data.setup_cents;
  monthlyCents = data.monthly_cents;
  await db.from("billing_plans").update({ monthly_price_id: monthlyPrice, setup_price_id: setupPrice }).eq("code", data.code);
  tenant = await createTenant(db, "reconcile");
  const { data: hb } = await db.from("provider_sync_state").select("*").eq("scope", BILLING_JOB_HEARTBEAT_SCOPE);
  heartbeatBefore = (hb ?? [])[0] ?? null;
});

afterAll(async () => {
  await deleteTenant(db, tenant.tenantId);
  await db.from("provider_sync_state").delete().eq("scope", tenant.tenantId);
  await db
    .from("billing_plans")
    .update({ monthly_price_id: originalPlan.monthly_price_id, setup_price_id: originalPlan.setup_price_id })
    .eq("code", originalPlan.code);
  if (heartbeatBefore) await db.from("provider_sync_state").upsert(heartbeatBefore);
  else await db.from("provider_sync_state").delete().eq("scope", BILLING_JOB_HEARTBEAT_SCOPE);
});

describe("billing reconcile", () => {
  it("recovers a first payment whose invoice.paid event died: D4 rows 0 -> 1", async () => {
    const customerId = id("cus");
    await db.rpc("billing_link_customer", { p_tenant_id: tenant.tenantId, p_stripe_customer_id: customerId });
    await db.rpc("billing_record_checkout_terms", { p_tenant_id: tenant.tenantId, p_setup_cents: setupCents });

    const sub: StripeSubscription = {
      id: id("sub"),
      customerId,
      status: "active",
      pauseCollection: false,
      cancelAtPeriodEnd: false,
      canceledAt: null,
      currentPeriodStart: nowSec() - 3600,
      currentPeriodEnd: nowSec() + 30 * 86400,
      priceIds: [monthlyPrice],
      created: nowSec() - 3600,
    };
    const total = monthlyCents + setupCents;
    const chargeId = id("ch");
    const pi = id("pi");
    const invoice: StripeInvoice = {
      id: id("in"),
      customerId,
      subscriptionId: sub.id,
      status: "paid",
      billingReason: "subscription_create",
      currency: "usd",
      amountPaidCents: total,
      paidAt: nowSec() - 120,
      lines: [
        { id: id("il"), priceId: monthlyPrice, amountCents: monthlyCents, subtotalCents: monthlyCents, discountCents: 0, taxCents: 0 },
        { id: id("il"), priceId: setupPrice, amountCents: setupCents, subtotalCents: setupCents, discountCents: 0, taxCents: 0 },
      ],
      payments: [{ paymentIntentId: pi, chargeId, status: "paid" }],
    };
    const charge: StripeCharge = {
      id: chargeId,
      amountCents: total,
      amountCapturedCents: total,
      amountRefundedCents: 0,
      currency: "usd",
      disputed: false,
      paymentIntentId: pi,
      customerId,
    };
    const fake = createStrictStripeFake({
      // Like Stripe, a list answers for the customer it is asked about.
      subscriptions: { list: async (q: { customerId: string }) => (q.customerId === customerId ? [sub] : []), retrieve: async () => sub },
      invoices: {
        list: async (q: { customerId: string }) => (q.customerId === customerId ? [invoice] : []),
        retrieve: async () => invoice,
      },
      charges: { retrieve: async () => charge, hasDispute: async () => false },
    });

    // No webhook ever arrived: no subscription row, no payment, no D4 row.
    expect(await db.from("setup_fee_refunds").select("id").eq("tenant_id", tenant.tenantId).then((r) => r.data)).toHaveLength(0);

    const result = await runBillingReconcile({ event: await createEventContext({ stripe: fake.stripe, alert }), alert, store: scopedStore(tenant.tenantId) });
    expect(result.failed).toBe(0);
    expect(result.firstPaymentsRecorded).toBe(1);
    const { data: d4 } = await db.from("setup_fee_refunds").select("*").eq("tenant_id", tenant.tenantId);
    expect(d4).toHaveLength(1);
    expect(d4?.[0]).toMatchObject({ state: "eligible", amount_cents: setupCents });
    const { data: payments } = await db.from("billing_payments").select("paid_at").eq("tenant_id", tenant.tenantId);
    const paidAt = Date.parse((payments?.[0] as { paid_at: string }).paid_at);
    expect(Date.parse((d4?.[0] as { window_ends_at: string }).window_ends_at)).toBeGreaterThan(paidAt);

    // A second run changes nothing and writes this tenant's state and the route's own heartbeat. It raises the recorded
    // payment's alert again, from our own rows (Q132): the same key, so the database keeps one.
    alerts.length = 0;
    const again = await runBillingReconcile({ event: await createEventContext({ stripe: fake.stripe, alert }), alert, store: scopedStore(tenant.tenantId) });
    expect(again.firstPaymentsRecorded).toBe(0);
    expect(alerts.filter((a) => a.kind === "new_business_paid")).toEqual([{ kind: "new_business_paid", ids: { tenant_id: tenant.tenantId } }]);
    expect(await db.from("billing_payments").select("id").eq("tenant_id", tenant.tenantId).then((r) => r.data)).toHaveLength(1);
    const { data: cursor } = await db.from("provider_sync_state").select("last_result").eq("provider", "stripe").eq("scope", tenant.tenantId).single();
    expect(cursor).toMatchObject({ last_result: "ok" });
    const { data: beat } = await db.from("provider_sync_state").select("last_run_at").eq("provider", "stripe").eq("scope", RECONCILE_HEARTBEAT_SCOPE).single();
    expect(Date.now() - Date.parse((beat as { last_run_at: string }).last_run_at)).toBeLessThan(60_000);
  });

  it("a stale jobs/billing heartbeat raises billing_job_stale: alerts 0 -> 1", async () => {
    await db.from("provider_sync_state").upsert({
      provider: "stripe",
      scope: BILLING_JOB_HEARTBEAT_SCOPE,
      last_run_at: new Date(Date.now() - 6 * 3_600_000).toISOString(),
      last_result: "ok",
    });
    alerts.length = 0;
    const result = await runBillingReconcile({ event: await createEventContext({ stripe: createStrictStripeFake({ subscriptions: { list: async () => [], retrieve: async () => { throw new Error("unused"); } } }).stripe, alert }), alert });
    expect(result.staleJob).toBe(true);
    expect(alerts.filter((a) => a.kind === "billing_job_stale")).toHaveLength(1);
  });

  it("a fresh jobs/billing heartbeat raises nothing", async () => {
    await db.from("provider_sync_state").upsert({
      provider: "stripe",
      scope: BILLING_JOB_HEARTBEAT_SCOPE,
      last_run_at: new Date().toISOString(),
      last_result: "ok",
    });
    alerts.length = 0;
    const result = await runBillingReconcile({ event: await createEventContext({ stripe: createStrictStripeFake({ subscriptions: { list: async () => [], retrieve: async () => { throw new Error("unused"); } } }).stripe, alert }), alert });
    expect(result.staleJob).toBe(false);
    expect(alerts.filter((a) => a.kind === "billing_job_stale")).toHaveLength(0);
  });

  it("a dead Stripe inbox row raises stripe_inbox_dead the same day", async () => {
    const key = id("evt");
    const { data, error } = await db
      .from("webhook_inbox")
      .insert({
        provider: "stripe",
        dedupe_key: key,
        delivery_id: key,
        event_type: "invoice.paid",
        payload: { scrubbed: true },
        state: "dead",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    alerts.length = 0;
    await runBillingReconcile({ event: await createEventContext({ stripe: createStrictStripeFake({ subscriptions: { list: async () => [], retrieve: async () => { throw new Error("unused"); } } }).stripe, alert }), alert });
    expect(alerts.filter((a) => a.kind === "stripe_inbox_dead" && a.ids.inbox_id === String(data?.id))).toHaveLength(1);
    await db.from("webhook_inbox").delete().eq("id", (data as { id: number }).id);
  });
});
