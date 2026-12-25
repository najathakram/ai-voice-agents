/**
 * S5-B integration: a signed Stripe event -> durable inbox -> processInboxBatch -> billing handlers -> the SQL RPCs, against
 * the LOCAL Supabase stack. Written for CI (not run on the laptop). Stripe is the STRICT FAKE (no network, no keys, test
 * data only): `getStripeBilling` is swapped for an in-memory world. Nothing here is live Stripe evidence.
 */
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { StripeCharge, StripeInvoice, StripeSubscription } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";

const hoisted = vi.hoisted(() => ({ stripe: null as unknown }));
vi.mock("@/integrations/stripe/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/integrations/stripe/client")>();
  return { ...original, getStripeBilling: () => ({ ok: true as const, stripe: hoisted.stripe }) };
});

import { ingestStripeWebhook } from "@/modules/billing/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const SECRET = "whsec_synthetic_integration_0001";
const run = randomUUID().slice(0, 8);
const monthlyPrice = `price_m_${run}`;
const setupPrice = `price_s_${run}`;

let alpha: SyntheticTenant;
let bravo: SyntheticTenant;
let charlie: SyntheticTenant;
let delta: SyntheticTenant;
let originalPlan: { monthly_price_id: string | null; setup_price_id: string | null; code: string };
let setupCents = 0;
let monthlyCents = 0;

// ---------------------------------------------------------------- the fake Stripe world
const world = {
  subs: new Map<string, StripeSubscription>(),
  invoices: new Map<string, StripeInvoice>(),
  charges: new Map<string, StripeCharge>(),
};
hoisted.stripe = createStrictStripeFake({
  subscriptions: { retrieve: async (id: string) => world.subs.get(id) as StripeSubscription },
  invoices: { retrieve: async (id: string) => world.invoices.get(id) as StripeInvoice },
  charges: { retrieve: async (id: string) => world.charges.get(id) as StripeCharge, hasDispute: async () => false },
}).stripe;

const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
const nowSec = () => Math.floor(Date.now() / 1000);

interface Buyer {
  tenant: SyntheticTenant;
  customerId: string;
}

async function buyer(tenant: SyntheticTenant, setupSentCents: number): Promise<Buyer> {
  const customerId = id("cus");
  const { error } = await db.rpc("billing_link_customer", { p_tenant_id: tenant.tenantId, p_stripe_customer_id: customerId });
  expect(error).toBeNull();
  const { error: termsError } = await db.rpc("billing_record_checkout_terms", {
    p_tenant_id: tenant.tenantId,
    p_setup_cents: setupSentCents,
  });
  expect(termsError).toBeNull();
  return { tenant, customerId };
}

function addSubscription(b: Buyer, over: Partial<StripeSubscription> = {}): StripeSubscription {
  const s: StripeSubscription = {
    id: id("sub"),
    customerId: b.customerId,
    status: "active",
    pauseCollection: false,
    cancelAtPeriodEnd: false,
    canceledAt: null,
    currentPeriodStart: nowSec() - 3600,
    currentPeriodEnd: nowSec() + 30 * 86400,
    priceIds: [monthlyPrice],
    created: nowSec() - 3600,
    ...over,
  };
  world.subs.set(s.id, s);
  return s;
}

function addFirstInvoice(b: Buyer, sub: StripeSubscription, withSetup: boolean): StripeInvoice {
  const chargeId = id("ch");
  const pi = id("pi");
  const lines = [
    { id: id("il"), priceId: monthlyPrice, amountCents: monthlyCents, subtotalCents: monthlyCents, discountCents: 0, taxCents: 0 },
    ...(withSetup
      ? [{ id: id("il"), priceId: setupPrice, amountCents: setupCents, subtotalCents: setupCents, discountCents: 0, taxCents: 0 }]
      : []),
  ];
  const total = lines.reduce((sum, l) => sum + l.subtotalCents, 0);
  const inv: StripeInvoice = {
    id: id("in"),
    customerId: b.customerId,
    subscriptionId: sub.id,
    status: "paid",
    billingReason: "subscription_create",
    currency: "usd",
    amountPaidCents: total,
    paidAt: nowSec() - 60,
    lines,
    payments: [{ paymentIntentId: pi, chargeId, status: "paid" }],
  };
  world.invoices.set(inv.id, inv);
  world.charges.set(chargeId, {
    id: chargeId,
    amountCents: total,
    amountCapturedCents: total,
    amountRefundedCents: 0,
    currency: "usd",
    disputed: false,
    paymentIntentId: pi,
    customerId: b.customerId,
  });
  return inv;
}

// ---------------------------------------------------------------- delivery
function event(type: string, object: Record<string, unknown>, eventId = id("evt")): { raw: string; eventId: string } {
  const raw = JSON.stringify({
    id: eventId,
    object: "event",
    api_version: "2026-11-18.endive",
    created: nowSec(),
    livemode: false,
    type,
    data: { object },
  });
  return { raw, eventId };
}

function signed(raw: string): Headers {
  const t = nowSec();
  const v1 = createHmac("sha256", SECRET).update(`${t}.${raw}`, "utf8").digest("hex");
  return new Headers({ "stripe-signature": `t=${t},v1=${v1}` });
}

async function deliver(raw: string) {
  return ingestStripeWebhook(raw, signed(raw), { webhookSecret: SECRET });
}

async function drain() {
  for (let i = 0; i < 10; i += 1) {
    // Failed rows back off; pull them forward so the loop sees them.
    await db.from("webhook_inbox").update({ next_attempt_at: new Date(0).toISOString() }).eq("provider", "stripe").eq("state", "failed");
    const r = await processInboxBatch({ batch: 50 }, db);
    if (r.claimed === 0) return;
  }
}

async function rows(table: string, tenantId: string) {
  const { data, error } = await db.from(table).select("*").eq("tenant_id", tenantId);
  expect(error).toBeNull();
  return data ?? [];
}

const subscriptionEvent = (type: string, sub: StripeSubscription, eventId?: string) =>
  event(type, { id: sub.id, customer: sub.customerId }, eventId);
const invoicePaidEvent = (inv: StripeInvoice, eventId?: string) =>
  event("invoice.paid", { id: inv.id, customer: inv.customerId, billing_reason: inv.billingReason }, eventId);

// ---------------------------------------------------------------- setup
beforeAll(async () => {
  const { data, error } = await db.from("billing_plans").select("*").eq("active", true).single();
  expect(error).toBeNull();
  originalPlan = { monthly_price_id: data.monthly_price_id, setup_price_id: data.setup_price_id, code: data.code };
  setupCents = data.setup_cents;
  monthlyCents = data.monthly_cents;
  const { error: updateError } = await db
    .from("billing_plans")
    .update({ monthly_price_id: monthlyPrice, setup_price_id: setupPrice })
    .eq("code", data.code);
  expect(updateError).toBeNull();
  alpha = await createTenant(db, "alpha");
  bravo = await createTenant(db, "bravo");
  charlie = await createTenant(db, "charlie");
  delta = await createTenant(db, "delta");
});

afterAll(async () => {
  for (const t of [alpha, bravo, charlie, delta]) await deleteTenant(db, t.tenantId);
  await db
    .from("billing_plans")
    .update({ monthly_price_id: originalPlan.monthly_price_id, setup_price_id: originalPlan.setup_price_id })
    .eq("code", originalPlan.code);
});

describe("Stripe webhook ingest", () => {
  it("a duplicate event is stored once and applies once", async () => {
    const b = await buyer(alpha, setupCents);
    const sub = addSubscription(b);
    const ev = subscriptionEvent("customer.subscription.created", sub);
    expect(await deliver(ev.raw)).toEqual({ status: 200, body: { received: true, duplicate: false } });
    expect((await deliver(ev.raw)).body).toEqual({ received: true, duplicate: true });
    const { data: inbox } = await db.from("webhook_inbox").select("id").eq("provider", "stripe").eq("dedupe_key", ev.eventId);
    expect(inbox).toHaveLength(1);
    await drain();
    expect(await rows("billing_subscriptions", alpha.tenantId)).toHaveLength(1);
  });

  it("updated arriving before created leaves one subscription row with the current state", async () => {
    const b = await buyer(bravo, setupCents);
    const sub = addSubscription(b, { cancelAtPeriodEnd: true });
    await deliver(subscriptionEvent("customer.subscription.updated", sub).raw);
    await deliver(subscriptionEvent("customer.subscription.created", sub).raw);
    await drain();
    const subs = await rows("billing_subscriptions", bravo.tenantId);
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({ stripe_subscription_id: sub.id, status: "active", cancel_at_period_end: true });
  });

  it("an invoice.paid replay (a second event for the same invoice) books one payment and one D4 row", async () => {
    const b = await buyer(charlie, setupCents);
    const sub = addSubscription(b);
    const inv = addFirstInvoice(b, sub, true);
    await deliver(invoicePaidEvent(inv).raw);
    await deliver(invoicePaidEvent(inv).raw);
    await drain();
    const payments = await rows("billing_payments", charlie.tenantId);
    const d4 = await rows("setup_fee_refunds", charlie.tenantId);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ stripe_invoice_id: inv.id, setup_line_cents: setupCents });
    expect(d4).toHaveLength(1);
    expect(d4[0]).toMatchObject({ state: "eligible", amount_cents: setupCents });
  });

  it("a checkout whose client_reference_id is tenant B but whose customer is tenant A's writes nothing", async () => {
    const b = await buyer(delta, setupCents);
    const sub = addSubscription(b);
    const ev = event("checkout.session.completed", {
      id: id("cs_test"),
      customer: b.customerId,
      subscription: sub.id,
      client_reference_id: bravo.tenantId,
      payment_status: "paid",
    });
    await deliver(ev.raw);
    await drain();
    expect(await rows("billing_subscriptions", delta.tenantId)).toHaveLength(0);
    expect(await rows("billing_subscriptions", bravo.tenantId).then((r) => r.filter((x) => x.stripe_subscription_id === sub.id))).toHaveLength(0);
    const { data: inbox } = await db.from("webhook_inbox").select("state, last_error").eq("provider", "stripe").eq("dedupe_key", ev.eventId).single();
    expect(inbox).toMatchObject({ state: "dead", last_error: "client_reference_mismatch" });
  });

  it("a returning business keeps its one D4 row when it pays a second first invoice", async () => {
    const tenant = await createTenant(db, "echo");
    try {
      const b = await buyer(tenant, setupCents);
      const first = addSubscription(b);
      const firstInv = addFirstInvoice(b, first, true);
      await deliver(invoicePaidEvent(firstInv).raw);
      await drain();
      const before = await rows("setup_fee_refunds", tenant.tenantId);
      expect(before).toHaveLength(1);

      // The first subscription ends; the business subscribes again with no setup line (second_setup_fee is off).
      world.subs.set(first.id, { ...first, status: "canceled", canceledAt: nowSec() });
      await deliver(subscriptionEvent("customer.subscription.deleted", first).raw);
      await drain();
      await db.rpc("billing_record_checkout_terms", { p_tenant_id: tenant.tenantId, p_setup_cents: 0 });
      const second = addSubscription(b);
      const secondInv = addFirstInvoice(b, second, false);
      await deliver(invoicePaidEvent(secondInv).raw);
      await drain();

      expect(await rows("billing_payments", tenant.tenantId)).toHaveLength(2);
      const after = await rows("setup_fee_refunds", tenant.tenantId);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: before[0]?.id, state: before[0]?.state, payment_id: before[0]?.payment_id });
    } finally {
      await deleteTenant(db, tenant.tenantId);
    }
  });

  it("a plan with setup 0 gives a not_offered D4 row and no alert-worthy hold", async () => {
    const tenant = await createTenant(db, "foxtrot");
    try {
      const b = await buyer(tenant, 0);
      const sub = addSubscription(b);
      const inv = addFirstInvoice(b, sub, false);
      await deliver(invoicePaidEvent(inv).raw);
      await drain();
      const d4 = await rows("setup_fee_refunds", tenant.tenantId);
      expect(d4).toHaveLength(1);
      expect(d4[0]).toMatchObject({ state: "not_offered", amount_cents: 0, hold_reason: null });
    } finally {
      await deleteTenant(db, tenant.tenantId);
    }
  });

  it("a signed event with a bad signature is refused before anything is stored", async () => {
    const ev = event("invoice.paid", { id: id("in"), customer: id("cus") });
    const res = await ingestStripeWebhook(ev.raw, new Headers({ "stripe-signature": "t=1,v1=bad" }), { webhookSecret: SECRET });
    expect(res.status).toBe(401);
    const { data } = await db.from("webhook_inbox").select("id").eq("provider", "stripe").eq("dedupe_key", ev.eventId);
    expect(data).toHaveLength(0);
  });
});
