import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  ingestStripeWebhook,
  MAX_STRIPE_WEBHOOK_BYTES,
  precheckStripeWebhook,
  toInboxPayload,
} from "@/modules/billing/ingest";

// Synthetic secret and events. Signatures are computed with node:crypto, not the SDK's helper (L-003).
const SECRET = "whsec_synthetic_ingest_secret_0001";
const now = () => Math.floor(Date.now() / 1000);

function sign(raw: string, secret: string, timestamp = now()): Headers {
  const v1 = createHmac("sha256", secret).update(`${timestamp}.${raw}`, "utf8").digest("hex");
  return new Headers({ "stripe-signature": `t=${timestamp},v1=${v1}` });
}

function event(type: string, object: Record<string, unknown>, id = "evt_synthetic_0001"): string {
  return JSON.stringify({
    id,
    object: "event",
    api_version: "2026-11-18.endive",
    created: 1_790_000_000,
    livemode: false,
    type,
    data: { object },
  });
}

function fakeDb(outcome: unknown = "inserted", error: unknown = null) {
  const rpc = vi.fn(async () => ({ data: outcome, error }));
  return { db: { rpc } as never, rpc };
}

describe("precheckStripeWebhook (before reading the body)", () => {
  it("rejects a request without a stripe-signature header with 401", () => {
    expect(precheckStripeWebhook(new Headers())?.status).toBe(401);
  });
  it("rejects an oversized request by content-length with 413", () => {
    const h = new Headers({ "stripe-signature": "t=1,v1=x", "content-length": String(MAX_STRIPE_WEBHOOK_BYTES + 1) });
    expect(precheckStripeWebhook(h)?.status).toBe(413);
  });
  it("lets a signed, normal-size request through to verification", () => {
    expect(precheckStripeWebhook(new Headers({ "stripe-signature": "t=1,v1=x", "content-length": "2048" }))).toBeNull();
  });
});

describe("ingestStripeWebhook", () => {
  it("answers 503 not_configured when no signing secret is set, and stores nothing", async () => {
    const { db, rpc } = fakeDb();
    const raw = event("invoice.paid", { id: "in_1", customer: "cus_1" });
    const res = await ingestStripeWebhook(raw, sign(raw, SECRET), { webhookSecret: null, db });
    expect(res).toEqual({ status: 503, body: { received: false, error: "not_configured" } });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("answers 413 for a body over 1 MB even when it is signed", async () => {
    const { db, rpc } = fakeDb();
    const raw = event("invoice.paid", { id: "in_1", customer: "cus_1", pad: "x".repeat(MAX_STRIPE_WEBHOOK_BYTES) });
    const res = await ingestStripeWebhook(raw, sign(raw, SECRET), { webhookSecret: SECRET, db });
    expect(res.status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("answers 401 for a bad signature, a re-serialized body and a missing header", async () => {
    const { db, rpc } = fakeDb();
    const raw = event("invoice.paid", { id: "in_1", customer: "cus_1" });
    const wrong = await ingestStripeWebhook(raw, sign(raw, "whsec_other"), { webhookSecret: SECRET, db });
    const reserialized = await ingestStripeWebhook(JSON.stringify(JSON.parse(raw), null, 2), sign(raw, SECRET), {
      webhookSecret: SECRET,
      db,
    });
    const missing = await ingestStripeWebhook(raw, new Headers(), { webhookSecret: SECRET, db });
    expect([wrong.status, reserialized.status, missing.status]).toEqual([401, 401, 401]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("stores a signed event once under its event id, with ids and the type only", async () => {
    const { db, rpc } = fakeDb("inserted");
    const raw = event("invoice.paid", {
      id: "in_abc123",
      customer: "cus_abc123",
      amount_paid: 89800,
      customer_email: "buyer@synthetic.test",
      customer_name: "Synthetic Buyer",
      payment_method_details: { card: { last4: "4242" } },
    });
    const res = await ingestStripeWebhook(raw, sign(raw, SECRET), { webhookSecret: SECRET, db });
    expect(res).toEqual({ status: 200, body: { received: true, duplicate: false } });
    expect(rpc).toHaveBeenCalledTimes(1);
    const [name, args] = rpc.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(name).toBe("inbox_enqueue");
    expect(args).toMatchObject({
      p_provider: "stripe",
      p_dedupe_key: "evt_synthetic_0001",
      p_event_type: "invoice.paid",
    });
    const stored = JSON.stringify(args.p_payload);
    expect(args.p_payload).toMatchObject({ object_id: "in_abc123", customer_id: "cus_abc123", event_type: "invoice.paid" });
    for (const forbidden of ["4242", "buyer@synthetic.test", "Synthetic Buyer", "89800", "card"]) {
      expect(stored).not.toContain(forbidden);
    }
  });

  it("acknowledges a signed event type billing does not handle, and stores nothing", async () => {
    const { db, rpc } = fakeDb();
    const raw = event("customer.created", { id: "cus_1" });
    const res = await ingestStripeWebhook(raw, sign(raw, SECRET), { webhookSecret: SECRET, db });
    expect(res).toEqual({ status: 200, body: { received: true, ignored: true } });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reports a duplicate delivery and a requeue of a dead event", async () => {
    const raw = event("invoice.paid", { id: "in_1", customer: "cus_1" });
    const dup = await ingestStripeWebhook(raw, sign(raw, SECRET), { webhookSecret: SECRET, db: fakeDb("duplicate").db });
    const requeued = await ingestStripeWebhook(raw, sign(raw, SECRET), { webhookSecret: SECRET, db: fakeDb("requeued").db });
    expect(dup.body).toEqual({ received: true, duplicate: true });
    expect(requeued.body).toEqual({ received: true, duplicate: false, requeued: true });
  });

  it("answers 500 when the inbox write fails, so Stripe retries", async () => {
    const raw = event("invoice.paid", { id: "in_1", customer: "cus_1" });
    const res = await ingestStripeWebhook(raw, sign(raw, SECRET), {
      webhookSecret: SECRET,
      db: fakeDb(null, { code: "XX000" }).db,
    });
    expect(res).toEqual({ status: 500, body: { received: false, error: "persist_failed" } });
  });

  it("answers 400 for a handled type whose object has no usable id", async () => {
    const { db, rpc } = fakeDb();
    const raw = event("invoice.paid", { customer: "cus_1" });
    const res = await ingestStripeWebhook(raw, sign(raw, SECRET), { webhookSecret: SECRET, db });
    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("toInboxPayload", () => {
  const base = { id: "evt_1", created: 1, livemode: false };
  it("keeps the Checkout fields the tenant check needs", () => {
    const p = toInboxPayload({
      ...base,
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_a1",
          customer: "cus_1",
          subscription: "sub_1",
          client_reference_id: "11111111-1111-4111-8111-111111111111",
          payment_status: "paid",
        },
      },
    });
    expect(p).toMatchObject({
      object_id: "cs_test_a1",
      customer_id: "cus_1",
      subscription_id: "sub_1",
      client_reference_id: "11111111-1111-4111-8111-111111111111",
      payment_status: "paid",
    });
  });
  it("reads a refund's charge and PaymentIntent, and a dispute's charge", () => {
    const refund = toInboxPayload({
      ...base,
      type: "refund.updated",
      data: { object: { id: "re_1", charge: "ch_1", payment_intent: "pi_1" } },
    });
    const dispute = toInboxPayload({
      ...base,
      type: "charge.dispute.created",
      data: { object: { id: "dp_1", charge: "ch_2", payment_intent: "pi_2" } },
    });
    expect(refund).toMatchObject({ charge_id: "ch_1", payment_intent_id: "pi_1" });
    expect(dispute).toMatchObject({ charge_id: "ch_2" });
  });
  it("uses a charge's own id as the charge id for charge.refunded", () => {
    const p = toInboxPayload({
      ...base,
      type: "charge.refunded",
      data: { object: { id: "ch_9", customer: "cus_1", payment_intent: "pi_9" } },
    });
    expect(p).toMatchObject({ object_id: "ch_9", charge_id: "ch_9", customer_id: "cus_1" });
  });
});
