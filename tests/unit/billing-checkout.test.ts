import { describe, expect, it } from "vitest";
import { StripeApiError, type StripePrice, type StripeSubscription } from "@/integrations/stripe/billing";
import { isUsableStripeKey, toCheckoutSessionParams, toRefundCreateParams } from "@/integrations/stripe/client";
import { createStrictStripeFake, StrictFakeError } from "@/integrations/stripe/fake";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createCheckoutSession,
  createCheckoutStore,
  createPortalSession,
  type BillingCheckoutStore,
  type CheckoutDeps,
} from "@/modules/billing/checkout";
import { parsePlanRow } from "@/modules/billing/plan";

// Test-only figures. The real ones live in the billing_plans row.
function planRow(overrides: Record<string, unknown> = {}) {
  return parsePlanRow({
    code: "test_plan",
    currency: "usd",
    monthly_price_id: "price_monthly1",
    setup_price_id: "price_setup1",
    portal_configuration_id: null,
    monthly_cents: 12_300,
    setup_cents: 45_600,
    allowance_minutes: 100,
    overage_cents_per_minute: 10,
    alert_thresholds: [80, 100],
    grace_days: 7,
    rounding: "period_ceil",
    min_real_call_seconds: 10,
    refund_window_hours: 336,
    settle_hours: 2,
    refund_mode: "approve",
    auto_approve_after_hours: 72,
    overage_mode: "off",
    cancel_after_refund: false,
    second_setup_fee: false,
    excluded_dispositions: [],
    ...overrides,
  });
}

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";

function price(id: string, cents: number, kind: "recurring" | "one_time", extra: Partial<StripePrice> = {}): StripePrice {
  return {
    id,
    active: true,
    currency: "usd",
    unitAmountCents: cents,
    type: kind,
    recurringInterval: kind === "recurring" ? "month" : null,
    recurringIntervalCount: kind === "recurring" ? 1 : null,
    ...extra,
  };
}

interface StoreState {
  statuses: string[];
  returning: boolean;
  customerId: string | null;
  recordedTerms: Array<{ tenantId: string; setupCents: number }>;
  linked: Array<{ tenantId: string; id: string }>;
}

function makeStore(state: Partial<StoreState> = {}): { store: BillingCheckoutStore; state: StoreState } {
  const s: StoreState = {
    statuses: [],
    returning: false,
    customerId: null,
    recordedTerms: [],
    linked: [],
    ...state,
  };
  return {
    state: s,
    store: {
      listSubscriptionStatuses: async () => s.statuses,
      hasPaymentHistory: async () => s.returning,
      getCustomerId: async () => s.customerId,
      linkCustomer: async (tenantId, id) => {
        s.linked.push({ tenantId, id });
        s.customerId = id;
        return id;
      },
      recordCheckoutTerms: async (tenantId, setupCents) => {
        s.recordedTerms.push({ tenantId, setupCents });
      },
    },
  };
}

const input = {
  tenantId: TENANT,
  tenantName: "Synthetic Roofing",
  successUrl: "https://app.example.test/billing?checkout=success",
  cancelUrl: "https://app.example.test/billing?checkout=canceled",
};

function stripeSub(status: string): StripeSubscription {
  return {
    id: "sub_s1",
    customerId: "cus_old1",
    status,
    pauseCollection: false,
    cancelAtPeriodEnd: false,
    canceledAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    priceIds: [],
    created: 1_790_000_000,
  };
}

function deps(over: {
  plan?: CheckoutDeps["plan"];
  state?: Partial<StoreState>;
  prices?: Record<string, StripePrice>;
  open?: Array<{ id: string; url: string | null; status: "open" }>;
  /** What Stripe itself lists for the customer (our mirror is state.statuses). */
  stripeSubs?: StripeSubscription[];
}) {
  const plan = over.plan ?? planRow();
  const prices = over.prices ?? {
    price_monthly1: price("price_monthly1", plan.monthlyCents, "recurring"),
    price_setup1: price("price_setup1", plan.setupCents, "one_time"),
  };
  const { store, state } = makeStore(over.state);
  const fake = createStrictStripeFake({
    prices: {
      retrieve: async (id: string) => {
        const p = prices[id];
        if (!p) throw new StripeApiError("resource_missing", 404);
        return p;
      },
    },
    subscriptions: { list: async () => over.stripeSubs ?? [] },
    customers: { create: async () => ({ id: "cus_new1", tenantId: TENANT }) },
    checkoutSessions: {
      listOpen: async () => over.open ?? [],
      expire: async () => undefined,
      create: async () => ({ id: "cs_1", url: "https://checkout.example.test/cs_1", status: "open" as const }),
    },
  });
  return { fake, state, d: { stripe: fake.stripe, store, plan, now: () => 1_790_000_000_000 } satisfies CheckoutDeps };
}

describe("createCheckoutSession: the happy path is pinned", () => {
  it("sends exactly [monthly, setup], no discounts, promotion codes off, ids only", async () => {
    const { fake, state, d } = deps({});
    const result = await createCheckoutSession(input, d);
    expect(result).toEqual({ ok: true, url: "https://checkout.example.test/cs_1" });
    const [call] = fake.callsOf("checkoutSessions.create");
    const [params, key] = call!.args as [Record<string, unknown>, { idempotencyKey: string }];
    expect(params).toEqual({
      customerId: "cus_new1",
      lineItems: [
        { priceId: "price_monthly1", quantity: 1 },
        { priceId: "price_setup1", quantity: 1 },
      ],
      clientReferenceId: TENANT,
      metadata: { tenant_id: TENANT, plan_code: "test_plan" },
      subscriptionMetadata: { checkout_setup_price: "price_setup1" },
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      allowPromotionCodes: false,
    });
    expect(key.idempotencyKey).toMatch(/^checkout:/);
    expect(state.recordedTerms).toEqual([{ tenantId: TENANT, setupCents: 45_600 }]);
  });

  it("never sends discounts or promotion codes (the SDK params carry neither)", () => {
    const sdk = toCheckoutSessionParams({
      customerId: "cus_x1",
      lineItems: [{ priceId: "price_monthly1", quantity: 1 }],
      clientReferenceId: TENANT,
      metadata: { tenant_id: TENANT },
      successUrl: "https://a.test/s",
      cancelUrl: "https://a.test/c",
      allowPromotionCodes: false,
    });
    expect(sdk.mode).toBe("subscription");
    expect(sdk.allow_promotion_codes).toBe(false);
    expect("discounts" in sdk).toBe(false);
  });

  it("creates the customer with the keyed idempotency and stores the mapping through the database", async () => {
    const { fake, state, d } = deps({});
    await createCheckoutSession(input, d);
    const [call] = fake.callsOf("customers.create");
    expect(call!.args[1]).toEqual({ idempotencyKey: `customer:${TENANT}` });
    expect(state.linked).toEqual([{ tenantId: TENANT, id: "cus_new1" }]);
  });
});

describe("createCheckoutSession: Q99 trial (plan.trial_days)", () => {
  const sent = (fake: ReturnType<typeof deps>["fake"]) => fake.callsOf("checkoutSessions.create")[0]!.args[0] as Record<string, unknown>;
  const todays = {
    customerId: "cus_new1",
    lineItems: [
      { priceId: "price_monthly1", quantity: 1 },
      { priceId: "price_setup1", quantity: 1 },
    ],
    clientReferenceId: TENANT,
    metadata: { tenant_id: TENANT, plan_code: "test_plan" },
    // Q129/Q130: with and without a trial, the subscription carries the setup Price that was agreed.
    subscriptionMetadata: { checkout_setup_price: "price_setup1" },
    successUrl: input.successUrl,
    cancelUrl: input.cancelUrl,
    allowPromotionCodes: false,
  };

  it("trial_days 0 (the default) sends exactly today's params, no trial key at all", async () => {
    const { fake, d } = deps({ plan: planRow({ trial_days: 0 }) });
    await createCheckoutSession(input, d);
    expect(sent(fake)).toEqual(todays);
    expect("trialPeriodDays" in sent(fake)).toBe(false);
    expect(planRow().trialDays).toBe(0);
  });

  it("trial_days above 0 sends the monthly line only with trialPeriodDays, still checks the setup Price and records the setup terms", async () => {
    const { fake, state, d } = deps({ plan: planRow({ trial_days: 7 }) });
    await createCheckoutSession(input, d);
    expect(sent(fake)).toEqual({ ...todays, lineItems: [{ priceId: "price_monthly1", quantity: 1 }], trialPeriodDays: 7 });
    expect(fake.callsOf("prices.retrieve").map((c) => c.args[0])).toEqual(["price_monthly1", "price_setup1"]);
    expect(state.recordedTerms).toEqual([{ tenantId: TENANT, setupCents: 45_600 }]);
  });

  it("the Stripe params carry subscription_data.trial_period_days only when a trial is asked for", () => {
    const base = { customerId: "cus_x1", lineItems: [{ priceId: "price_monthly1", quantity: 1 }], clientReferenceId: TENANT, metadata: {}, successUrl: "https://a.test/s", cancelUrl: "https://a.test/c", allowPromotionCodes: false as const };
    expect(toCheckoutSessionParams({ ...base, trialPeriodDays: 7 }).subscription_data).toEqual({ trial_period_days: 7 });
    expect("subscription_data" in toCheckoutSessionParams(base)).toBe(false);
  });

  it("a plan with no setup fee still trials, with the monthly line and terms 0", async () => {
    const { fake, state, d } = deps({ plan: planRow({ trial_days: 7, setup_cents: 0, setup_price_id: null }) });
    await createCheckoutSession(input, d);
    expect(sent(fake)).toMatchObject({ lineItems: [{ priceId: "price_monthly1", quantity: 1 }], trialPeriodDays: 7 });
    expect(state.recordedTerms).toEqual([{ tenantId: TENANT, setupCents: 0 }]);
  });

  it("no trial for a business that ever had a subscription row (canceled or lapsed), or any payment", async () => {
    for (const state of [{ statuses: ["canceled"] }, { statuses: ["incomplete_expired"] }, { statuses: [], returning: true }]) {
      const { fake, d } = deps({ plan: planRow({ trial_days: 7 }), state });
      await createCheckoutSession(input, d);
      expect("trialPeriodDays" in sent(fake), JSON.stringify(state)).toBe(false);
    }
    const lapsed = deps({ plan: planRow({ trial_days: 7 }), state: { statuses: ["canceled"] } });
    await createCheckoutSession(input, lapsed.d);
    expect(sent(lapsed.fake)).toMatchObject({ lineItems: [{ priceId: "price_monthly1", quantity: 1 }, { priceId: "price_setup1", quantity: 1 }] });
  });

  it("a trial_days above 30 or below 0 is not a plan", () => {
    expect(() => planRow({ trial_days: 31 })).toThrow();
    expect(() => planRow({ trial_days: -1 })).toThrow();
  });
});

describe("createCheckoutSession: refusals", () => {
  it("refuses when a Price amount differs from the plan row", async () => {
    const plan = planRow();
    const { fake, d } = deps({
      plan,
      prices: {
        price_monthly1: price("price_monthly1", plan.monthlyCents + 100, "recurring"),
        price_setup1: price("price_setup1", plan.setupCents, "one_time"),
      },
    });
    expect(await createCheckoutSession(input, d)).toEqual({ ok: false, reason: "price_mismatch" });
    expect(fake.callsOf("checkoutSessions.create")).toHaveLength(0);
    expect(fake.callsOf("customers.create")).toHaveLength(0);
  });

  it("refuses when a Price currency differs from the plan row", async () => {
    const plan = planRow();
    const { fake, d } = deps({
      plan,
      prices: {
        price_monthly1: price("price_monthly1", plan.monthlyCents, "recurring", { currency: "eur" }),
        price_setup1: price("price_setup1", plan.setupCents, "one_time"),
      },
    });
    expect(await createCheckoutSession(input, d)).toEqual({ ok: false, reason: "price_mismatch" });
    expect(fake.callsOf("checkoutSessions.create")).toHaveLength(0);
  });

  it("refuses an inactive Price or a monthly Price that is not monthly", async () => {
    const plan = planRow();
    const inactive = deps({
      plan,
      prices: {
        price_monthly1: price("price_monthly1", plan.monthlyCents, "recurring", { active: false }),
        price_setup1: price("price_setup1", plan.setupCents, "one_time"),
      },
    });
    expect(await createCheckoutSession(input, inactive.d)).toEqual({ ok: false, reason: "price_mismatch" });
    const yearly = deps({
      plan,
      prices: {
        price_monthly1: price("price_monthly1", plan.monthlyCents, "recurring", { recurringInterval: "year" }),
        price_setup1: price("price_setup1", plan.setupCents, "one_time"),
      },
    });
    expect(await createCheckoutSession(input, yearly.d)).toEqual({ ok: false, reason: "price_mismatch" });
  });

  it("refuses with a subscription that is not in a terminal state", async () => {
    for (const status of ["active", "past_due", "incomplete", "trialing", "unpaid", "paused"]) {
      const { fake, d } = deps({ state: { statuses: [status] } });
      expect(await createCheckoutSession(input, d)).toEqual({ ok: false, reason: "already_subscribed" });
      expect(fake.callsOf("checkoutSessions.create")).toHaveLength(0);
    }
  });

  it("refuses when Stripe lists a live subscription our mirror does not have yet (webhook not processed)", async () => {
    for (const status of ["incomplete", "active", "past_due", "trialing"]) {
      for (const customerId of [null, "cus_old1"]) {
        const { fake, d } = deps({ state: { statuses: [], customerId }, stripeSubs: [stripeSub(status)] });
        expect(await createCheckoutSession(input, d)).toEqual({ ok: false, reason: "already_subscribed" });
        expect(fake.callsOf("checkoutSessions.create")).toHaveLength(0);
      }
    }
  });

  it("a terminal subscription at Stripe does not block a new checkout", async () => {
    const { fake, d } = deps({ stripeSubs: [stripeSub("canceled"), stripeSub("incomplete_expired")] });
    expect((await createCheckoutSession(input, d)).ok).toBe(true);
    expect(fake.callsOf("subscriptions.list")).toHaveLength(1);
  });

  it("checks open sessions for a brand-new customer too", async () => {
    const { fake, d } = deps({ open: [{ id: "cs_open", url: "https://checkout.example.test/cs_open", status: "open" }] });
    expect(await createCheckoutSession(input, d)).toEqual({
      ok: false,
      reason: "session_open",
      resumeUrl: "https://checkout.example.test/cs_open",
    });
    expect(fake.callsOf("checkoutSessions.create")).toHaveLength(0);
  });

  it("allows a new checkout after a canceled subscription", async () => {
    const { d } = deps({ state: { statuses: ["canceled", "incomplete_expired"] } });
    expect((await createCheckoutSession(input, d)).ok).toBe(true);
  });

  it("refuses while a session is open, and hands back the open one to resume", async () => {
    const { fake, d } = deps({
      state: { customerId: "cus_old1" },
      open: [{ id: "cs_open", url: "https://checkout.example.test/cs_open", status: "open" }],
    });
    expect(await createCheckoutSession(input, d)).toEqual({
      ok: false,
      reason: "session_open",
      resumeUrl: "https://checkout.example.test/cs_open",
    });
    expect(fake.callsOf("checkoutSessions.create")).toHaveLength(0);
  });

  it("restart expires the open session first, then creates a fresh one", async () => {
    const { fake, d } = deps({
      state: { customerId: "cus_old1" },
      open: [{ id: "cs_open", url: "https://checkout.example.test/cs_open", status: "open" }],
    });
    expect((await createCheckoutSession({ ...input, restart: true }, d)).ok).toBe(true);
    expect(fake.callsOf("checkoutSessions.expire")).toHaveLength(1);
    expect(fake.callsOf("checkoutSessions.create")).toHaveLength(1);
  });

  it("refuses when the plan row has no Stripe price ids yet", async () => {
    const { fake, d } = deps({ plan: planRow({ monthly_price_id: null }) });
    expect(await createCheckoutSession(input, d)).toEqual({ ok: false, reason: "prices_missing" });
    expect(fake.calls).toHaveLength(0);
  });

  it("a Stripe failure becomes a generic refusal, never the Stripe message", async () => {
    const plan = planRow();
    const { store } = makeStore();
    const fake = createStrictStripeFake({
      prices: {
        retrieve: async () => {
          throw new StripeApiError("api_connection_error");
        },
      },
    });
    const result = await createCheckoutSession(input, { stripe: fake.stripe, store, plan, now: Date.now });
    expect(result).toEqual({ ok: false, reason: "stripe_error" });
  });
});

describe("setup line follows the plan row (pricing addendum)", () => {
  it("setup_cents 0 sends lines [monthly] and retrieves no setup Price", async () => {
    const plan = planRow({ setup_cents: 0, setup_price_id: null });
    const { fake, state, d } = deps({
      plan,
      prices: { price_monthly1: price("price_monthly1", plan.monthlyCents, "recurring") },
    });
    expect((await createCheckoutSession(input, d)).ok).toBe(true);
    const [call] = fake.callsOf("checkoutSessions.create");
    expect((call!.args[0] as { lineItems: unknown[] }).lineItems).toEqual([{ priceId: "price_monthly1", quantity: 1 }]);
    const retrieved = fake.callsOf("prices.retrieve").map((c) => c.args[0]);
    expect(retrieved).toEqual(["price_monthly1"]);
    expect(state.recordedTerms).toEqual([{ tenantId: TENANT, setupCents: 0 }]);
  });

  it("a returning business gets no setup line while second_setup_fee is false", async () => {
    const { fake, state, d } = deps({ state: { returning: true } });
    expect((await createCheckoutSession(input, d)).ok).toBe(true);
    const [call] = fake.callsOf("checkoutSessions.create");
    expect((call!.args[0] as { lineItems: unknown[] }).lineItems).toHaveLength(1);
    expect(state.recordedTerms[0]?.setupCents).toBe(0);
  });

  it("a returning business is charged a second setup fee when the plan row says so", async () => {
    const plan = planRow({ second_setup_fee: true });
    const { fake, d } = deps({ plan, state: { returning: true } });
    expect((await createCheckoutSession(input, d)).ok).toBe(true);
    const [call] = fake.callsOf("checkoutSessions.create");
    expect((call!.args[0] as { lineItems: unknown[] }).lineItems).toHaveLength(2);
  });

  it("a founding Price matches a row with the same setup amount; a stale Price is refused", async () => {
    // The owner lowers the setup fee on the plan row and swaps the Stripe price id; an older Price must not slip through.
    const founding = planRow({ setup_cents: 29_900, setup_price_id: "price_setup_founding" });
    const ok = deps({
      plan: founding,
      prices: {
        price_monthly1: price("price_monthly1", founding.monthlyCents, "recurring"),
        price_setup_founding: price("price_setup_founding", 29_900, "one_time"),
      },
    });
    expect((await createCheckoutSession(input, ok.d)).ok).toBe(true);

    const stale = deps({
      plan: founding,
      prices: {
        price_monthly1: price("price_monthly1", founding.monthlyCents, "recurring"),
        price_setup_founding: price("price_setup_founding", 59_900, "one_time"),
      },
    });
    expect(await createCheckoutSession(input, stale.d)).toEqual({ ok: false, reason: "price_mismatch" });
    expect(stale.fake.callsOf("checkoutSessions.create")).toHaveLength(0);
  });
});

describe("createPortalSession", () => {
  it("opens the portal for the customer mapped to the tenant", async () => {
    const { store } = makeStore({ customerId: "cus_old1" });
    const fake = createStrictStripeFake({
      customers: { retrieve: async () => ({ id: "cus_old1", tenantId: TENANT }) },
      billingPortalSessions: { create: async () => ({ url: "https://portal.example.test/p1" }) },
    });
    const result = await createPortalSession(
      { tenantId: TENANT, returnUrl: "https://app.example.test/billing" },
      { stripe: fake.stripe, store, plan: planRow({ portal_configuration_id: "bpc_test1" }), now: Date.now },
    );
    expect(result).toEqual({ ok: true, url: "https://portal.example.test/p1" });
    const [call] = fake.callsOf("billingPortalSessions.create");
    expect((call!.args[0] as { customerId: string }).customerId).toBe("cus_old1");
    expect((call!.args[0] as { configurationId?: string }).configurationId).toBe("bpc_test1");
    expect((call!.args[1] as { idempotencyKey: string }).idempotencyKey).toMatch(/^portal:/);
  });

  it("refuses when the plan row has no portal configuration id (never the account default)", async () => {
    const { store } = makeStore({ customerId: "cus_old1" });
    const fake = createStrictStripeFake({});
    const result = await createPortalSession(
      { tenantId: TENANT, returnUrl: "https://a.test/b" },
      { stripe: fake.stripe, store, plan: planRow({ portal_configuration_id: null }), now: Date.now },
    );
    expect(result).toEqual({ ok: false, reason: "not_configured" });
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses when the business has no customer, or Stripe says the customer belongs to another tenant", async () => {
    const none = makeStore({ customerId: null });
    const fake = createStrictStripeFake({});
    expect(
      await createPortalSession({ tenantId: TENANT, returnUrl: "https://a.test/b" }, {
        stripe: fake.stripe,
        store: none.store,
        plan: planRow({ portal_configuration_id: "bpc_test1" }),
        now: Date.now,
      }),
    ).toEqual({ ok: false, reason: "no_customer" });

    const mapped = makeStore({ customerId: "cus_old1" });
    const foreign = createStrictStripeFake({
      customers: { retrieve: async () => ({ id: "cus_old1", tenantId: OTHER_TENANT }) },
    });
    expect(
      await createPortalSession({ tenantId: TENANT, returnUrl: "https://a.test/b" }, {
        stripe: foreign.stripe,
        store: mapped.store,
        plan: planRow({ portal_configuration_id: "bpc_test1" }),
        now: Date.now,
      }),
    ).toEqual({ ok: false, reason: "no_customer" });
    expect(foreign.callsOf("billingPortalSessions.create")).toHaveLength(0);
  });
});

describe("which Stripe keys are usable", () => {
  it("outside production only test keys, secret or restricted", () => {
    for (const env of ["local", "test", "staging"]) {
      expect(isUsableStripeKey("sk_test_abc123", env)).toBe(true);
      expect(isUsableStripeKey("rk_test_abc123", env)).toBe(true);
      expect(isUsableStripeKey("sk_live_abc123", env)).toBe(false);
      expect(isUsableStripeKey("rk_live_abc123", env)).toBe(false);
      expect(isUsableStripeKey("whsec_abc123", env)).toBe(false);
    }
  });

  it("in production a live key is allowed, an unknown shape is not", () => {
    expect(isUsableStripeKey("rk_live_abc123", "production")).toBe(true);
    expect(isUsableStripeKey("sk_live_abc123", "production")).toBe(true);
    expect(isUsableStripeKey("pk_live_abc123", "production")).toBe(false);
  });

  it("production refuses a test key", () => {
    expect(isUsableStripeKey("sk_test_abc123", "production")).toBe(false);
    expect(isUsableStripeKey("rk_test_abc123", "production")).toBe(false);
  });
});

describe("strict fake and request mapping", () => {
  it("an operation the test did not implement throws", async () => {
    const fake = createStrictStripeFake({});
    await expect(fake.stripe.refunds.create({ paymentIntentId: "pi_1", amountCents: 1, reason: "requested_by_customer", metadata: {} }, { idempotencyKey: "k" })).rejects.toBeInstanceOf(StrictFakeError);
    expect(fake.callsOf("refunds.create")).toHaveLength(1);
  });

  it("a refund is a partial refund on the PaymentIntent for the amount given", () => {
    const sdk = toRefundCreateParams({
      paymentIntentId: "pi_1",
      amountCents: 7_000,
      reason: "requested_by_customer",
      metadata: { refund_row_id: "r1" },
    });
    expect(sdk).toEqual({
      payment_intent: "pi_1",
      amount: 7_000,
      reason: "requested_by_customer",
      metadata: { refund_row_id: "r1" },
    });
  });
});

describe("[Q98] hasPaymentHistory: any payment row counts, so the setup fee is charged once per business", () => {
  const storeWith = (rows: Array<{ amount_captured_cents: number; amount_refunded_cents: number }>) => {
    const answer = Promise.resolve({ data: rows, error: null });
    // Both shapes answer, so the check is about the rows' figures and not about how they were asked for.
    const query = { select: () => query, eq: () => Object.assign(answer, { limit: () => answer }) };
    return createCheckoutStore({ from: () => query } as unknown as SupabaseClient);
  };
  const row = (captured: number, refunded: number) => ({ amount_captured_cents: captured, amount_refunded_cents: refunded });

  it("no payment row: a new customer (the setup fee is charged)", async () => {
    expect(await storeWith([]).hasPaymentHistory("t")).toBe(false);
  });

  it("a first payment refunded in full still counts as payment history for the setup fee (charged once per business)", async () => {
    expect(await storeWith([row(57_900, 57_900)]).hasPaymentHistory("t")).toBe(true);
  });

  it("a partial refund, or no refund: a returning customer", async () => {
    expect(await storeWith([row(57_900, 45_600)]).hasPaymentHistory("t")).toBe(true);
    expect(await storeWith([row(57_900, 0)]).hasPaymentHistory("t")).toBe(true);
    expect(await storeWith([row(57_900, 57_900), row(12_300, 0)]).hasPaymentHistory("t")).toBe(true);
  });
});
