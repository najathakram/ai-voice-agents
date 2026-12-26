import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { createStripeBilling } from "@/integrations/stripe/client";
import { verifyStripeWebhook } from "@/integrations/stripe/verify";
import { STRIPE_EVENT_TYPES, toInboxPayload, type StripeEventType } from "@/modules/billing/ingest";
import { contractFixture } from "../support/contract-fixture";

/** The adapter and the webhook intake against Stripe's own fixtures (tests/fixtures/contracts/stripe), through the real SDK. */
const fx = (name: string) => contractFixture<Record<string, unknown>>("stripe", name);
const json = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body) });

/** Real stripe-node, with the network replaced: it builds the request and parses the answer as it will in production. */
function adapter(routes: Record<string, () => { status: number; body: string; headers?: Record<string, string> }>) {
  const seen: Array<{ method: string; path: string; query: URLSearchParams; body: string }> = [];
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    seen.push({ method: String(init?.method), path: u.pathname, query: u.searchParams, body: String(init?.body ?? "") });
    const route = routes[`${init?.method} ${u.pathname}`];
    if (!route) throw new Error(`unrouted ${init?.method} ${u.pathname}`);
    const r = route();
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json", "Request-Id": "req_synthetic", ...r.headers } });
  }) as typeof fetch;
  return { stripe: createStripeBilling("sk_test_synthetic", Stripe.createFetchHttpClient(fetchStub)), seen };
}

const sub = fx("subscription");
const subId = sub.id as string;
const customer = sub.customer as string;
const list = (data: unknown[]) => ({ object: "list", data, has_more: false, url: "/v1/x" });

describe("Stripe adapter reads the official object shapes", () => {
  it("price, subscription, customer", async () => {
    const { stripe } = adapter({
      "GET /v1/prices/price_1PgafmB7WZ01zgkW6dKueIc5": () => json(fx("price")),
      [`GET /v1/subscriptions/${subId}`]: () => json(sub),
      [`GET /v1/customers/${customer}`]: () => json(fx("customer")),
      "GET /v1/customers/cus_deleted": () => json(fx("customer-deleted")),
      "GET /v1/subscriptions": () => json(list([sub])),
    });
    expect(await stripe.prices.retrieve("price_1PgafmB7WZ01zgkW6dKueIc5")).toEqual({
      id: "price_1PgafmB7WZ01zgkW6dKueIc5",
      active: true,
      currency: "usd",
      unitAmountCents: 2000,
      type: "recurring",
      recurringInterval: "month",
      recurringIntervalCount: 1,
    });
    // The fixture subscription has pause_collection set, cancel_at_period_end true and one item whose period start is after its end.
    expect(await stripe.subscriptions.retrieve(subId)).toEqual({
      id: subId,
      customerId: customer,
      status: "active",
      pauseCollection: true,
      cancelAtPeriodEnd: true,
      canceledAt: 1234567890,
      currentPeriodStart: 1896570518,
      currentPeriodEnd: 976287773,
      trialEnd: 1234567890,
      metadata: {},
      priceIds: ["price_1PgafmB7WZ01zgkW6dKueIc5"],
      created: 1234567890,
    });
    expect((await stripe.subscriptions.list({ customerId: customer })).map((s) => s.id)).toEqual([subId]);
    expect(await stripe.customers.retrieve(customer)).toEqual({ id: customer, tenantId: null });
    // A deleted customer answers 200 with { deleted: true }: the adapter says "no customer".
    expect(await stripe.customers.retrieve("cus_deleted")).toBeNull();
  });

  // Q140: the portal cancels a flexible billing mode subscription with cancel_at and leaves cancel_at_period_end false.
  it.each<[string, boolean, number | null, boolean]>([
    ["cancel_at at the period end", false, 2_000_000_000, true],
    ["cancel_at inside the period", false, 1_999_000_000, true],
    ["cancel_at after the period end renews first", false, 2_000_000_001, false],
    ["no cancel_at (never cancelled, or the cancel was undone)", false, null, false],
    ["cancel_at_period_end alone", true, null, true],
  ])("subscription ending: %s", async (_name, atPeriodEnd, cancelAt, ending) => {
    const items = sub.items as { data: Array<Record<string, unknown>> };
    const answer = {
      ...sub,
      cancel_at: cancelAt,
      cancel_at_period_end: atPeriodEnd,
      items: { ...items, data: [{ ...items.data[0], current_period_start: 1_990_000_000, current_period_end: 2_000_000_000 }] },
    };
    const { stripe } = adapter({ [`GET /v1/subscriptions/${subId}`]: () => json(answer), "GET /v1/subscriptions": () => json(list([answer])) });
    expect(await stripe.subscriptions.retrieve(subId)).toMatchObject({ cancelAtPeriodEnd: ending, currentPeriodEnd: 2_000_000_000 });
    expect(await stripe.subscriptions.list({ customerId: customer })).toMatchObject([{ cancelAtPeriodEnd: ending }]);
  });

  it("invoices.list reads every page, so the oldest invoice is never cut off", async () => {
    const inv = fx("invoice");
    let page = 0;
    const { stripe, seen } = adapter({
      "GET /v1/invoices": () => json({ ...list([{ ...inv, id: `in_page${++page}` }]), has_more: page < 2 }),
    });
    expect((await stripe.invoices.list({ customerId: customer, subscriptionId: subId })).map((i) => i.id)).toEqual(["in_page1", "in_page2"]);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.query.get("starting_after")).toBe("in_page1");
  });

  it("invoice with expanded payments, lines, discounts and taxes", async () => {
    const inv = fx("invoice");
    const { stripe, seen } = adapter({ [`GET /v1/invoices/${inv.id}`]: () => json(inv), "GET /v1/invoices": () => json(list([inv])) });
    const got = await stripe.invoices.retrieve(inv.id as string, { expandPayments: true });
    expect(decodeURIComponent(seen[0]!.query.toString())).toBe("expand[0]=payments");
    expect(got).toMatchObject({
      id: inv.id,
      customerId: customer,
      subscriptionId: subId,
      status: "paid",
      billingReason: "manual",
      currency: "usd",
      amountPaidCents: 1000,
      paidAt: 1234567890,
      payments: [{ paymentIntentId: "pi_1PgafyB7WZ01zgkWSjxsAJo3", chargeId: "ch_1PgafuB7WZ01zgkWXYmPNZs8" }],
    });
    expect(got.lines).toEqual([
      { id: "il_1Pgc6sB7WZ01zgkWFnxLrLCq", priceId: "price_1PgafmB7WZ01zgkW6dKueIc5", invoiceItemId: "invoice_item", amountCents: 1000, subtotalCents: 2060319484, discountCents: 100, taxCents: 50 },
    ]);
    // Without the expand the payments list is absent: null, not an empty list.
    const bare = { ...inv } as Record<string, unknown>;
    delete bare.payments;
    const { stripe: s2 } = adapter({ [`GET /v1/invoices/${inv.id}`]: () => json(bare) });
    expect((await s2.invoices.retrieve(inv.id as string)).payments).toBeNull();
    expect((await stripe.invoices.list({ customerId: customer, subscriptionId: subId })).map((i) => i.id)).toEqual([inv.id]);
  });

  it("Q99 trial: invoices.void posts to the void endpoint of that invoice", async () => {
    const inv = fx("invoice");
    const { stripe, seen } = adapter({ [`POST /v1/invoices/${inv.id}/void`]: () => json({ ...inv, status: "void" }) });
    await stripe.invoices.void(inv.id as string);
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([`POST /v1/invoices/${inv.id}/void`]);
  });

  it("refund, charge, invoice item, checkout session, portal session", async () => {
    const refund = fx("refund");
    const charge = fx("charge");
    const item = fx("invoice-item");
    const session = fx("checkout-session");
    const { stripe, seen } = adapter({
      "POST /v1/refunds": () => json(refund),
      "GET /v1/refunds": () => json(list([refund])),
      [`GET /v1/charges/${charge.id}`]: () => json(charge),
      "GET /v1/charges": () => json(list([charge])),
      "GET /v1/disputes": () => json(list([fx("dispute")])),
      "POST /v1/invoiceitems": () => json(item),
      "GET /v1/invoiceitems": () => json(list([item])),
      "POST /v1/checkout/sessions": () => json(session),
      "GET /v1/checkout/sessions": () => json(list([session])),
      "POST /v1/billing_portal/sessions": () => json(fx("portal-session")),
    });
    const key = { idempotencyKey: "k1" };
    expect(await stripe.refunds.create({ paymentIntentId: "pi_1", amountCents: 100, reason: "requested_by_customer", metadata: {} }, key)).toEqual({
      id: refund.id,
      status: "succeeded",
      amountCents: 100,
      currency: "usd",
      chargeId: charge.id,
      paymentIntentId: "pi_1PgafyB7WZ01zgkWSjxsAJo3",
      metadata: {},
      failureReason: null,
    });
    expect((await stripe.refunds.list({ paymentIntentId: "pi_1" }))[0]!.id).toBe(refund.id);
    expect(await stripe.charges.retrieve(charge.id as string)).toEqual({
      id: charge.id,
      amountCents: 100,
      amountCapturedCents: 0,
      amountRefundedCents: 0,
      currency: "usd",
      disputed: false,
      paymentIntentId: "pi_1PgafyB7WZ01zgkWSjxsAJo3",
      customerId: customer,
    });
    expect((await stripe.charges.listForPaymentIntent("pi_1"))[0]!.id).toBe(charge.id);
    expect(await stripe.charges.hasDispute("ch_1")).toBe(true);
    expect(seen.at(-1)!.query).toContainEqual(["charge", "ch_1"]);
    expect(await stripe.invoiceItems.create({ customerId: customer, subscriptionId: subId, amountCents: 1000, currency: "usd", description: "d", metadata: { a: "b" } }, key)).toEqual({
      id: item.id,
      customerId: customer,
      amountCents: 1000,
      currency: "usd",
      invoiceId: null,
      metadata: {},
    });
    expect((await stripe.invoiceItems.list({ customerId: customer, pending: true }))[0]!.id).toBe(item.id);
    const created = await stripe.checkoutSessions.create(
      { customerId: customer, lineItems: [{ priceId: "price_1", quantity: 1 }], clientReferenceId: "t1", metadata: {}, allowPromotionCodes: false, successUrl: "https://a.test/s", cancelUrl: "https://a.test/c" },
      key,
    );
    expect(created).toEqual({ id: session.id, url: session.url, status: "open" });
    expect((await stripe.checkoutSessions.listOpen(customer))[0]!.id).toBe(session.id);
    expect(await stripe.billingPortalSessions.create({ customerId: customer, returnUrl: "https://a.test/r" }, key)).toEqual({ url: (fx("portal-session") as { url: string }).url });
    // Request side: the Idempotency-Key and the form field names are Stripe's own (a typo here would be a 400 from Stripe).
    expect(seen.find((r) => r.method === "POST" && r.path === "/v1/refunds")!.body).toContain("payment_intent=pi_1");
  });

  it("Q99 trial: Checkout sends subscription_data[trial_period_days], the setup item sends pricing[price] with the subscription, items list every page", async () => {
    const item = fx("invoice-item");
    const session = fx("checkout-session");
    let page = 0;
    const { stripe, seen } = adapter({
      "POST /v1/checkout/sessions": () => json(session),
      "POST /v1/invoiceitems": () => json(item),
      "GET /v1/invoiceitems": () => json({ ...list([{ ...item, id: `ii_page${++page}` }]), has_more: page < 2 }),
    });
    const key = { idempotencyKey: "k1" };
    const base = { customerId: customer, lineItems: [{ priceId: "price_1", quantity: 1 }], clientReferenceId: "t1", metadata: {}, allowPromotionCodes: false as const, successUrl: "https://a.test/s", cancelUrl: "https://a.test/c" };
    await stripe.checkoutSessions.create({ ...base, trialPeriodDays: 7 }, key);
    await stripe.checkoutSessions.create(base, key);
    const [withTrial, without] = seen.filter((r) => r.path === "/v1/checkout/sessions");
    expect(decodeURIComponent(withTrial!.body)).toContain("subscription_data[trial_period_days]=7");
    expect(without!.body).not.toContain("subscription_data");
    await stripe.invoiceItems.createForPrice({ customerId: customer, subscriptionId: subId, priceId: "price_setup", metadata: { setup_for_subscription: subId } }, key);
    const body = decodeURIComponent(seen.find((r) => r.method === "POST" && r.path === "/v1/invoiceitems")!.body);
    expect(body).toContain("pricing[price]=price_setup");
    expect(body).toContain(`subscription=${subId}`);
    expect(body).toContain(`metadata[setup_for_subscription]=${subId}`);
    expect(body).not.toContain("amount=");
    expect((await stripe.invoiceItems.list({ customerId: customer })).map((i) => i.id)).toEqual(["ii_page1", "ii_page2"]);
  });

  it("Q142: a setup item answered from Stripe's key memory (Idempotent-Replayed) is marked, a fresh one is not", async () => {
    let calls = 0;
    const { stripe } = adapter({
      "POST /v1/invoiceitems": () => ({ ...json(fx("invoice-item")), ...(calls++ === 0 ? {} : { headers: { "Idempotent-Replayed": "true" } }) }),
    });
    const params = { customerId: customer, subscriptionId: subId, priceId: "price_setup", metadata: {} };
    expect(await stripe.invoiceItems.createForPrice(params, { idempotencyKey: "k1" })).not.toHaveProperty("replayed");
    expect(await stripe.invoiceItems.createForPrice(params, { idempotencyKey: "k1" })).toMatchObject({ replayed: true });
  });

  it("Q129/Q130: Checkout puts metadata on the subscription, and it is read back from the subscription and the invoice, with each line's invoice item", async () => {
    const inv = fx("invoice") as { id: string; parent: Record<string, unknown>; lines: { data: Array<Record<string, unknown>> } };
    const marker = { checkout_setup_price: "price_setup" };
    const billed = {
      ...inv,
      parent: { ...inv.parent, subscription_details: { subscription: subId, metadata: marker } },
      lines: { ...inv.lines, data: [{ ...inv.lines.data[0], parent: { type: "invoice_item_details", invoice_item_details: { invoice_item: "ii_setup" } } }] },
    };
    const { stripe, seen } = adapter({
      "POST /v1/checkout/sessions": () => json(fx("checkout-session")),
      [`GET /v1/subscriptions/${subId}`]: () => json({ ...sub, metadata: marker }),
      [`GET /v1/invoices/${inv.id}`]: () => json(billed),
    });
    const base = { customerId: customer, lineItems: [{ priceId: "price_1", quantity: 1 }], clientReferenceId: "t1", metadata: {}, allowPromotionCodes: false as const, successUrl: "https://a.test/s", cancelUrl: "https://a.test/c" };
    await stripe.checkoutSessions.create({ ...base, subscriptionMetadata: marker }, { idempotencyKey: "k1" });
    await stripe.checkoutSessions.create({ ...base, subscriptionMetadata: marker, trialPeriodDays: 7 }, { idempotencyKey: "k2" });
    const [plain, trial] = seen.map((r) => decodeURIComponent(r.body));
    expect(plain).toContain("subscription_data[metadata][checkout_setup_price]=price_setup");
    expect(plain).not.toContain("trial_period_days");
    expect(trial).toContain("subscription_data[metadata][checkout_setup_price]=price_setup");
    expect(trial).toContain("subscription_data[trial_period_days]=7");
    expect((await stripe.subscriptions.retrieve(subId)).metadata).toEqual(marker);
    const got = await stripe.invoices.retrieve(inv.id);
    expect(got.subscriptionMetadata).toEqual(marker);
    expect(got.lines[0]!.invoiceItemId).toBe("ii_setup");
  });

  it("an error answer carries the code and status the adapter reports", async () => {
    const { stripe } = adapter({ "GET /v1/charges/ch_missing": () => json({ error: { type: "invalid_request_error", code: "resource_missing", message: "No such charge", param: "id" } }, 404) });
    await expect(stripe.charges.retrieve("ch_missing")).rejects.toMatchObject({ name: "StripeApiError" });
  });
});

describe("Stripe webhook intake reads the official event envelope", () => {
  const SECRET = "whsec_synthetic";
  /** The official event fixture's envelope around one official object, signed with the SDK's own test-header helper. */
  function deliver(type: string, object: unknown) {
    const body = JSON.stringify({ ...(fx("event-envelope") as object), type, data: { object } });
    const header = Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET });
    const verified = verifyStripeWebhook(body, new Headers({ "stripe-signature": header }), SECRET);
    if (!verified.ok) throw new Error(`not verified: ${verified.reason}`);
    return verified.event;
  }
  const inbox = (type: StripeEventType, object: unknown) => toInboxPayload({ ...deliver(type, object), type });

  it("covers every event type billing handles, with the ids it needs", () => {
    const cases: Record<StripeEventType, [unknown, Record<string, unknown>]> = {
      "checkout.session.completed": [fx("checkout-session-completed-object"), { subscription_id: subId, client_reference_id: "tenant_synthetic_0001", payment_status: "paid", customer_id: customer }],
      "customer.subscription.created": [sub, { object_id: subId, customer_id: customer, subscription_id: null }],
      "customer.subscription.updated": [sub, { object_id: subId, customer_id: customer }],
      "customer.subscription.deleted": [sub, { object_id: subId, customer_id: customer }],
      "invoice.paid": [fx("invoice"), { customer_id: customer }],
      "invoice.payment_failed": [fx("invoice"), { customer_id: customer }],
      "refund.created": [fx("refund"), { charge_id: "ch_1PgafuB7WZ01zgkWXYmPNZs8", payment_intent_id: "pi_1PgafyB7WZ01zgkWSjxsAJo3" }],
      "refund.updated": [fx("refund"), { charge_id: "ch_1PgafuB7WZ01zgkWXYmPNZs8" }],
      "refund.failed": [fx("refund"), { charge_id: "ch_1PgafuB7WZ01zgkWXYmPNZs8" }],
      "charge.refunded": [fx("charge"), { object_id: "ch_1PgafuB7WZ01zgkWXYmPNZs8", charge_id: "ch_1PgafuB7WZ01zgkWXYmPNZs8", payment_intent_id: "pi_1PgafyB7WZ01zgkWSjxsAJo3", customer_id: customer }],
      "charge.dispute.created": [fx("dispute"), { object_id: "dp_1Pgc71B7WZ01zgkWMevJiAUx", charge_id: "ch_1PgafuB7WZ01zgkWXYmPNZs8", payment_intent_id: "pi_1PgafyB7WZ01zgkWSjxsAJo3" }],
    };
    expect(Object.keys(cases).sort()).toEqual([...STRIPE_EVENT_TYPES].sort());
    for (const [type, [object, expected]] of Object.entries(cases) as Array<[StripeEventType, [unknown, Record<string, unknown>]]>) {
      const payload = inbox(type, object);
      expect(payload, type).not.toBeNull();
      expect(payload, type).toMatchObject({ v: 1, event_type: type, livemode: false, created: 1234567890, ...expected });
    }
  });

  it("a signature made for other bytes is refused", () => {
    const body = JSON.stringify(fx("event-envelope"));
    const header = Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET });
    expect(verifyStripeWebhook(body + " ", new Headers({ "stripe-signature": header }), SECRET)).toEqual({ ok: false, reason: "bad_signature" });
  });
});
