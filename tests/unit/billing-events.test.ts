import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { StripeCharge, StripeInvoice, StripePrice, StripeSubscription } from "@/integrations/stripe/billing";
import { StripeApiError } from "@/integrations/stripe/billing";
import { createStrictStripeFake, StrictFakeError } from "@/integrations/stripe/fake";
import {
  BillingPermanentError,
  createBillingEventStore,
  handleStripeInboxRow,
  recordFirstPaymentForInvoice,
  setupLineFigures,
  type BillingAlertKind,
  type BillingEventStore,
  type EventDeps,
  type SetupFeeRow,
} from "@/modules/billing/events";
import type { EmailProvider } from "@/integrations/email/provider";
import { runPlatformAlertEmails, type PlatformAlertRow, type PlatformAlertStore, type PlatformEmailSummary } from "@/modules/billing/platform-alerts";
import { isHeartbeatStale, runBillingReconcile, type ReconcileStore } from "@/modules/billing/reconcile";
import { audienceFor, notificationForAlert } from "@/modules/billing/notifier";
import { parsePlanRow } from "@/modules/billing/plan";
import type { StripeInboxPayload } from "@/modules/billing/ingest";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const PERIOD = "33333333-3333-4333-8333-333333333333";
const NOW = Date.parse("2026-12-11T12:00:00.000Z");

// Test-only figures; the real ones live in the billing_plans row.
const plan = parsePlanRow({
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
});

function payload(over: Partial<StripeInboxPayload>): StripeInboxPayload {
  return {
    v: 1,
    event_id: "evt_1",
    event_type: "customer.subscription.updated",
    created: 1,
    livemode: false,
    object_id: "sub_1",
    customer_id: "cus_A",
    subscription_id: null,
    charge_id: null,
    payment_intent_id: null,
    client_reference_id: null,
    payment_status: null,
    ...over,
  };
}

function sub(over: Partial<StripeSubscription> = {}): StripeSubscription {
  return {
    id: "sub_1",
    customerId: "cus_A",
    status: "active",
    pauseCollection: false,
    cancelAtPeriodEnd: false,
    canceledAt: null,
    currentPeriodStart: 1_790_000_000,
    currentPeriodEnd: 1_792_592_000,
    priceIds: ["price_monthly1"],
    created: 1_790_000_000,
    ...over,
  };
}

function invoice(over: Partial<StripeInvoice> = {}): StripeInvoice {
  return {
    id: "in_1",
    customerId: "cus_A",
    subscriptionId: "sub_1",
    status: "paid",
    billingReason: "subscription_create",
    currency: "usd",
    amountPaidCents: 57_900,
    paidAt: 1_790_000_100,
    lines: [
      { id: "il_m", priceId: "price_monthly1", amountCents: 12_300, subtotalCents: 12_300, discountCents: 0, taxCents: 0 },
      { id: "il_s", priceId: "price_setup1", amountCents: 45_600, subtotalCents: 45_600, discountCents: 0, taxCents: 0 },
    ],
    payments: [{ paymentIntentId: "pi_1", chargeId: "ch_1", status: "paid" }],
    ...over,
  };
}

function charge(over: Partial<StripeCharge> = {}): StripeCharge {
  return {
    id: "ch_1",
    amountCents: 57_900,
    amountCapturedCents: 57_900,
    amountRefundedCents: 0,
    currency: "usd",
    disputed: false,
    paymentIntentId: "pi_1",
    customerId: "cus_A",
    ...over,
  };
}

type FirstPaymentAnswer = { recorded: boolean; reason?: string; paymentId?: string; d4?: string; d4Id?: string; d4State?: string; d4HoldReason?: string };

interface Harness {
  deps: EventDeps;
  alerts: Array<{ kind: BillingAlertKind; ids: Record<string, string> }>;
  writes: Record<string, unknown[]>;
  fake: ReturnType<typeof createStrictStripeFake>;
}

function harness(opts: {
  stripe?: Parameters<typeof createStrictStripeFake>[0];
  customers?: Record<string, string>;
  held?: Array<{ id: string; stripe_subscription_id: string; status: string; past_due_since?: string | null }>;
  planCode?: string | null;
  /** What the database answers to applySubscription; a second live subscription is refused there, under the tenant lock. */
  applyResult?: { applied: boolean; reason?: string };
  periods?: Array<{ id: string; overage_state: string }>;
  clock?: () => number;
  refundResult?: { applied: boolean; d4Id?: string; d4State?: string };
  firstPayment?: FirstPaymentAnswer | ((call: number) => FirstPaymentAnswer);
  /** What the database answers to holdForDispute; `unknown_payment` when no payment row has the charge. */
  disputeResult?: { applied: boolean; held: boolean; reason?: string };
  /** What the business's setup fee row reads as (null: none); an Error makes the read fail. */
  setupFee?: SetupFeeRow | null | Error;
  /** The plan the subscription is on (default: the test plan with a setup fee). */
  plan?: typeof plan;
  /** The setup cents the business's Checkout recorded (default: the plan's). */
  checkoutSetupCents?: number;
  /** Whether the subscription row has a payment that still counts as paid. */
  paid?: boolean;
}): Harness {
  const writes: Record<string, unknown[]> = {};
  const record = (name: string, arg: unknown) => {
    (writes[name] ??= []).push(arg);
  };
  const customers = opts.customers ?? { cus_A: TENANT_A };
  const alerts: Harness["alerts"] = [];
  const store: BillingEventStore = {
    tenantForCustomer: async (id) => customers[id] ?? null,
    listSubscriptions: async () => opts.held ?? [],
    planCodeForPrices: async () => (opts.planCode === undefined ? "test_plan" : opts.planCode),
    planForSubscription: async () => opts.plan ?? plan,
    checkoutSetupCents: async (t) => {
      record("checkoutSetupCents", t);
      return opts.checkoutSetupCents ?? (opts.plan ?? plan).setupCents;
    },
    hasCountedPayment: async (id) => {
      record("hasCountedPayment", id);
      return opts.paid ?? false;
    },
    applySubscription: async (a) => {
      record("applySubscription", a);
      return opts.applyResult ?? { applied: true };
    },
    recordFirstPayment: async (a) => {
      record("recordFirstPayment", a);
      const answer = typeof opts.firstPayment === "function" ? opts.firstPayment(writes.recordFirstPayment!.length - 1) : opts.firstPayment;
      return answer ?? { recorded: true, d4: "created", d4Id: "d4-1", d4State: "eligible" };
    },
    setupFeeRow: async (t) => {
      record("setupFeeRow", t);
      if (opts.setupFee instanceof Error) throw opts.setupFee;
      return opts.setupFee ?? null;
    },
    recordRefundEvent: async (a) => {
      record("recordRefundEvent", a);
      return opts.refundResult ?? { applied: true };
    },
    holdForDispute: async (c, ch) => {
      record("holdForDispute", { c, ch });
      return opts.disputeResult ?? { applied: true, held: true };
    },
    periodsAwaitingOverage: async () => opts.periods ?? [],
    overageToFinalReview: async (id, from) => {
      record("overageToFinalReview", { id, from });
      return true;
    },
  };
  const fake = createStrictStripeFake({ ...opts.stripe, charges: { hasDispute: async () => false, ...opts.stripe?.charges } });
  return {
    deps: {
      stripe: fake.stripe,
      store,
      alert: (kind, ids) => {
        alerts.push({ kind, ids });
      },
      now: opts.clock ?? (() => NOW),
    },
    alerts,
    writes,
    fake,
  };
}

describe("subscription events", () => {
  it("re-fetches the subscription and applies it for the tenant billing_customers names", async () => {
    const h = harness({ stripe: { subscriptions: { retrieve: async () => sub() } } });
    const tenant = await handleStripeInboxRow({ payload: payload({}) }, h.deps);
    expect(tenant).toBe(TENANT_A);
    expect(h.fake.callsOf("subscriptions.retrieve")).toHaveLength(1);
    expect(h.writes.applySubscription?.[0]).toMatchObject({
      customerId: "cus_A",
      subscriptionId: "sub_1",
      planCode: "test_plan",
      status: "active",
      periodStart: new Date(1_790_000_000 * 1000).toISOString(),
    });
  });

  it("stamps the compare-and-set key with the time taken before the re-fetch, not the event time", async () => {
    let tick = NOW;
    const clock = () => (tick += 1000);
    const stamps: string[] = [];
    const h = harness({ clock, stripe: { subscriptions: { retrieve: async () => sub() } } });
    const original = h.deps.store.applySubscription;
    h.deps.store.applySubscription = async (a) => {
      stamps.push(a.updatedKey);
      return original(a);
    };
    // An event created long ago, processed second, still carries a LATER key than the one processed first.
    await handleStripeInboxRow({ payload: payload({ created: 100 }) }, h.deps);
    await handleStripeInboxRow({ payload: payload({ created: 1 }) }, h.deps);
    expect(stamps).toHaveLength(2);
    expect(Date.parse(stamps[1] as string)).toBeGreaterThan(Date.parse(stamps[0] as string));
    expect(stamps[0]).toBe(new Date(NOW + 1000).toISOString());
  });

  it("treats a customer it never linked as not ours: completes, writes nothing", async () => {
    const h = harness({
      customers: {},
      stripe: { subscriptions: { retrieve: async () => sub({ customerId: "cus_foreign" }) } },
    });
    expect(await handleStripeInboxRow({ payload: payload({}) }, h.deps)).toBeNull();
    expect(h.writes.applySubscription).toBeUndefined();
  });

  it("a second live subscription is refused by the database: duplicate_payment is alerted once, for platform admins only", async () => {
    const h = harness({
      applyResult: { applied: false, reason: "duplicate_payment" },
      stripe: { subscriptions: { retrieve: async () => sub({ id: "sub_second" }) } },
    });
    await handleStripeInboxRow({ payload: payload({ object_id: "sub_second" }) }, h.deps);
    expect(h.writes.applySubscription).toHaveLength(1);
    expect(h.alerts).toEqual([{ kind: "duplicate_payment", ids: { tenant_id: TENANT_A, subscription_id: "sub_second" } }]);
    expect(audienceFor(notificationForAlert("duplicate_payment", h.alerts[0]!.ids).kind)).toEqual(["platform_admin"]);
    expect(h.fake.calls.map((c) => c.op)).toEqual(["subscriptions.retrieve"]); // nothing canceled, refunded or charged
  });

  it("applies the subscription and raises no alert when the database accepts it", async () => {
    const h = harness({ stripe: { subscriptions: { retrieve: async () => sub() } } });
    await handleStripeInboxRow({ payload: payload({}) }, h.deps);
    expect(h.writes.applySubscription).toHaveLength(1);
    expect(h.alerts).toEqual([]);
  });

  it("a price that matches no plan is permanent and alerts", async () => {
    const h = harness({ planCode: null, stripe: { subscriptions: { retrieve: async () => sub() } } });
    await expect(handleStripeInboxRow({ payload: payload({}) }, h.deps)).rejects.toBeInstanceOf(BillingPermanentError);
    expect(h.alerts.map((a) => a.kind)).toEqual(["unknown_plan"]);
    expect(h.writes.applySubscription).toBeUndefined();
  });

  it("an object Stripe says is missing is permanent; any other Stripe failure is retried", async () => {
    const missing = harness({
      stripe: {
        subscriptions: {
          retrieve: async () => {
            throw new StripeApiError("resource_missing", 404);
          },
        },
      },
    });
    await expect(handleStripeInboxRow({ payload: payload({}) }, missing.deps)).rejects.toBeInstanceOf(BillingPermanentError);
    const flaky = harness({
      stripe: {
        subscriptions: {
          retrieve: async () => {
            throw new StripeApiError("api_connection_error", 503);
          },
        },
      },
    });
    const error = await handleStripeInboxRow({ payload: payload({}) }, flaky.deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StripeApiError);
    expect(error).not.toBeInstanceOf(BillingPermanentError);
  });

  it("an alert whose save fails is raised, so the inbox row is retried instead of dropping the alert (Q100)", async () => {
    const h = harness({ planCode: null, stripe: { subscriptions: { retrieve: async () => sub() } } });
    h.deps.alert = () => {
      throw new Error("billing_alert_failed");
    };
    const error = await handleStripeInboxRow({ payload: payload({}) }, h.deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BillingPermanentError); // retryable: the alert is raised before the plan is refused, so every retry raises it again until it is saved
  });

  it("alerts billing_lapsed when Stripe reports the subscription canceled", async () => {
    const h = harness({ stripe: { subscriptions: { retrieve: async () => sub({ status: "canceled" }) } } });
    await handleStripeInboxRow({ payload: payload({}) }, h.deps);
    expect(h.alerts.map((a) => a.kind)).toEqual(["billing_lapsed"]);
  });

  it("a canceled duplicate tells nobody the plan lapsed while the business holds another live subscription; a canceled only subscription still does", async () => {
    const canceled = { stripe: { subscriptions: { retrieve: async () => sub({ id: "sub_dup", status: "canceled" }) } } };
    const dup = harness({ ...canceled, held: [{ id: "row1", stripe_subscription_id: "sub_1", status: "active" }, { id: "row2", stripe_subscription_id: "sub_dup", status: "canceled" }] });
    await handleStripeInboxRow({ payload: payload({}) }, dup.deps);
    expect(dup.alerts).toEqual([]);
    const only = harness({ ...canceled, held: [{ id: "row2", stripe_subscription_id: "sub_dup", status: "canceled" }, { id: "row0", stripe_subscription_id: "sub_old", status: "incomplete_expired" }] });
    await handleStripeInboxRow({ payload: payload({}) }, only.deps);
    expect(only.alerts.map((a) => a.kind)).toEqual(["billing_lapsed"]);
  });

  it("an unpaid subscription whose spell a newer webhook already cleared (the business paid) tells nobody, even with a cancel at period end asked for", async () => {
    const h = harness({
      held: [{ id: "row1", stripe_subscription_id: "sub_1", status: "active", past_due_since: null }],
      stripe: { subscriptions: { retrieve: async () => sub({ status: "unpaid", canceledAt: 1_790_000_000, cancelAtPeriodEnd: true }) } },
    });
    await handleStripeInboxRow({ payload: payload({}) }, h.deps);
    expect(h.alerts).toEqual([]);
  });

  it("passes pause_collection and cancel_at_period_end to the ledger", async () => {
    const h = harness({
      stripe: { subscriptions: { retrieve: async () => sub({ pauseCollection: true, cancelAtPeriodEnd: true }) } },
    });
    await handleStripeInboxRow({ payload: payload({}) }, h.deps);
    expect(h.writes.applySubscription?.[0]).toMatchObject({ pauseCollection: true, cancelAtPeriodEnd: true });
  });
});

describe("checkout.session.completed", () => {
  const completed = (over: Partial<StripeInboxPayload> = {}) =>
    payload({
      event_type: "checkout.session.completed",
      object_id: "cs_test_1",
      subscription_id: "sub_1",
      client_reference_id: TENANT_A,
      payment_status: "paid",
      ...over,
    });

  it("applies the subscription when client_reference_id agrees with billing_customers", async () => {
    const h = harness({ stripe: { subscriptions: { retrieve: async () => sub() } } });
    expect(await handleStripeInboxRow({ payload: completed() }, h.deps)).toBe(TENANT_A);
    expect(h.writes.applySubscription).toHaveLength(1);
  });

  it("writes nothing when the session names tenant B but the customer is tenant A's", async () => {
    const h = harness({});
    await expect(
      handleStripeInboxRow({ payload: completed({ client_reference_id: TENANT_B }) }, h.deps),
    ).rejects.toBeInstanceOf(BillingPermanentError);
    expect(h.alerts.map((a) => a.kind)).toEqual(["checkout_tenant_mismatch"]);
    expect(h.fake.calls).toHaveLength(0);
    expect(Object.keys(h.writes)).toHaveLength(0);
  });

  it("a session with no client_reference_id is a mismatch too", async () => {
    const h = harness({});
    await expect(
      handleStripeInboxRow({ payload: completed({ client_reference_id: null }) }, h.deps),
    ).rejects.toBeInstanceOf(BillingPermanentError);
  });

  it("an unpaid session activates nothing", async () => {
    const h = harness({});
    await handleStripeInboxRow({ payload: completed({ payment_status: "unpaid" }) }, h.deps);
    expect(h.fake.calls).toHaveLength(0);
    expect(h.writes.applySubscription).toBeUndefined();
  });

  it("a second paid session for a business with a live subscription is duplicate_payment", async () => {
    const h = harness({
      applyResult: { applied: false, reason: "duplicate_payment" },
      stripe: { subscriptions: { retrieve: async () => sub({ id: "sub_second" }) } },
    });
    await handleStripeInboxRow({ payload: completed({ subscription_id: "sub_second" }) }, h.deps);
    expect(h.alerts.filter((a) => a.kind === "duplicate_payment")).toHaveLength(1);
  });
});

describe("invoice.paid (first payment)", () => {
  const paid = payload({ event_type: "invoice.paid", object_id: "in_1" });
  const stripeFor = (inv: StripeInvoice, ch: StripeCharge | null = charge()) => ({
    invoices: { retrieve: async () => inv },
    subscriptions: { retrieve: async () => sub() },
    charges: { retrieve: async () => ch as StripeCharge },
  });

  it("records the setup line, the PaymentIntent, the charge, the currency and paid_at", async () => {
    const h = harness({ stripe: stripeFor(invoice()) });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({
      customerId: "cus_A",
      subscriptionId: "sub_1",
      invoiceId: "in_1",
      paymentIntentId: "pi_1",
      chargeId: "ch_1",
      currency: "usd",
      setupLineCents: 45_600,
      setupTaxCents: 0,
      capturedCents: 57_900,
      refundedCents: 0,
      paidAt: new Date(1_790_000_100 * 1000).toISOString(),
    });
  });

  it("applies the subscription first, so invoice.paid before customer.subscription.created works", async () => {
    const h = harness({ stripe: stripeFor(invoice()) });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.fake.callsOf("subscriptions.retrieve")).toHaveLength(1);
    expect(h.writes.applySubscription).toHaveLength(1);
  });

  it("computes the setup amount after discount from subtotal minus the line's discount, plus tax apart", async () => {
    const discounted = invoice({
      amountPaidCents: 47_900,
      lines: [
        { id: "il_m", priceId: "price_monthly1", amountCents: 12_300, subtotalCents: 12_300, discountCents: 0, taxCents: 0 },
        // `amountCents` deliberately wrong: the code must not trust it.
        { id: "il_s", priceId: "price_setup1", amountCents: 999_999, subtotalCents: 45_600, discountCents: 10_000, taxCents: 100 },
      ],
    });
    const h = harness({ stripe: stripeFor(discounted) });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ setupLineCents: 35_600, setupTaxCents: 100 });
    expect(setupLineFigures(discounted.lines[1]!)).toEqual({ lineCents: 35_600, taxCents: 100 });
  });

  it("never lets a discount push the figure below zero", () => {
    expect(
      setupLineFigures({ id: "il", priceId: "p", amountCents: 0, subtotalCents: 100, discountCents: 500, taxCents: 0 }),
    ).toEqual({ lineCents: 0, taxCents: 0 });
  });

  it("passes no setup line when the setup Price is not on the invoice", async () => {
    const noSetup = invoice({ lines: [invoice().lines[0]!], amountPaidCents: 12_300 });
    const h = harness({ stripe: stripeFor(noSetup, charge({ amountCapturedCents: 12_300 })), firstPayment: { recorded: true, d4: "created", d4Id: "d4-1", d4State: "held" } });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ setupLineCents: null });
    expect(h.alerts.map((a) => a.kind)).toEqual(["setup_fee_held", "new_business_paid"]);
  });

  it("treats a setup figure larger than the amount paid as not found", async () => {
    const odd = invoice({ amountPaidCents: 100 });
    const h = harness({ stripe: stripeFor(odd, charge({ amountCapturedCents: 100 })) });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ setupLineCents: null, setupTaxCents: 0 });
  });

  it("alerts and opens no D4 row on a currency mismatch (the RPC says so)", async () => {
    const h = harness({
      stripe: stripeFor(invoice({ currency: "eur" })),
      firstPayment: { recorded: true, d4: "none", reason: "currency_mismatch" },
    });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.alerts.map((a) => a.kind)).toEqual(["currency_mismatch", "new_business_paid"]);
  });

  it("raises new_business_paid with the business id once, for the staff only; the same invoice again gives the same key", async () => {
    const h = harness({ stripe: stripeFor(invoice()) });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.alerts).toEqual([{ kind: "new_business_paid", ids: { tenant_id: TENANT_A } }]);
    const n = notificationForAlert("new_business_paid", { tenant_id: TENANT_A });
    expect(n.dedupeKey).toBe(`alert:new_business_paid:tenant_id=${TENANT_A}`);
    expect(audienceFor(n.kind)).toEqual(["platform_admin"]);
    await handleStripeInboxRow({ payload: paid }, h.deps); // even if the store recorded it twice, the key is the same
    expect(new Set(h.alerts.map((a) => notificationForAlert(a.kind, a.ids).dedupeKey)).size).toBe(1);
  });

  it("raises no new_business_paid for a not-first payment (recorded is false; a duplicate replays, see Q98 below)", async () => {
    const h = harness({ stripe: stripeFor(invoice()), firstPayment: { recorded: false, reason: "not_first_payment" } });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.alerts).toEqual([]);
  });

  it("a $0 subscription_create invoice (a trial) records nothing and tells nobody", async () => {
    const h = harness({ stripe: stripeFor(invoice({ amountPaidCents: 0, lines: [invoice().lines[0]!] }), charge({ amountCapturedCents: 0 })) });
    expect(await handleStripeInboxRow({ payload: paid }, h.deps)).toBe(TENANT_A);
    expect(h.writes.recordFirstPayment).toBeUndefined();
    expect(h.alerts).toEqual([]);
  });

  it("the first invoice above $0 on a subscription_cycle (day 7 of a trial) is the first payment", async () => {
    const h = harness({ stripe: stripeFor(invoice({ billingReason: "subscription_cycle" })) });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ invoiceId: "in_1", capturedCents: 57_900, setupLineCents: 45_600 });
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid"]);
  });

  it("a subscription_update invoice above $0 (staff end the trial early) records the same", async () => {
    const h = harness({ stripe: stripeFor(invoice({ billingReason: "subscription_update" })) });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment).toHaveLength(1);
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid"]);
  });

  it("a paid invoice with no setup line when checkout promised one raises setup_line_missing, not new_business_paid", async () => {
    const noSetup = invoice({ lines: [invoice().lines[0]!], amountPaidCents: 12_300 });
    const h = harness({
      stripe: stripeFor(noSetup, charge({ amountCapturedCents: 12_300 })),
      firstPayment: { recorded: true, d4: "created", d4Id: "d4-1", d4State: "held", d4HoldReason: "setup_line_missing" },
    });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.alerts.map((a) => a.kind)).toEqual(["setup_fee_held", "setup_line_missing"]);
  });

  it("an invoice paid above $0 whose charge the RPC sees as $0 is retried, never dropped", async () => {
    const h = harness({ stripe: stripeFor(invoice()), firstPayment: { recorded: false, reason: "zero_amount" } });
    const error = await handleStripeInboxRow({ payload: paid }, h.deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BillingPermanentError);
  });

  it("the store maps the RPC's d4_hold_reason, so a rename cannot bring back new_business_paid", async () => {
    const rpc = async () => ({ data: { recorded: true, d4: "created", d4_id: "x", d4_state: "held", d4_hold_reason: "setup_line_missing" }, error: null });
    const store = createBillingEventStore({ rpc } as unknown as SupabaseClient);
    const out = await store.recordFirstPayment({
      customerId: "cus_A", subscriptionId: "sub_1", invoiceId: "in_1", paymentIntentId: null, chargeId: null, currency: "usd",
      setupLineCents: null, setupSubtotalCents: null, setupTaxCents: 0, capturedCents: 100, refundedCents: 0, paidAt: "2026-12-11T00:00:00.000Z",
    });
    expect(out).toMatchObject({ d4State: "held", d4HoldReason: "setup_line_missing" });
  });

  it("a manual invoice is skipped, and a second paid invoice (not_first_payment) tells nobody", async () => {
    const h = harness({ stripe: stripeFor(invoice({ billingReason: "manual" })) });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment).toBeUndefined();
    const h2 = harness({ stripe: stripeFor(invoice({ billingReason: "subscription_cycle" })), firstPayment: { recorded: false, reason: "not_first_payment" } });
    await handleStripeInboxRow({ payload: paid }, h2.deps);
    expect(h2.alerts).toEqual([]);
  });

  it("a renewal invoice of another kind records nothing", async () => {
    const h = harness({ stripe: stripeFor(invoice({ billingReason: "manual" })) });
    expect(await handleStripeInboxRow({ payload: paid }, h.deps)).toBe(TENANT_A);
    expect(h.writes.recordFirstPayment).toBeUndefined();
  });

  it("an invoice that is not paid yet is retried, not booked", async () => {
    const h = harness({ stripe: stripeFor(invoice({ status: "open" })) });
    const error = await handleStripeInboxRow({ payload: paid }, h.deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BillingPermanentError);
    expect(h.writes.recordFirstPayment).toBeUndefined();
  });

  it("a charge that belongs to another customer is permanent", async () => {
    const h = harness({ stripe: stripeFor(invoice(), charge({ customerId: "cus_other" })) });
    await expect(handleStripeInboxRow({ payload: paid }, h.deps)).rejects.toBeInstanceOf(BillingPermanentError);
    expect(h.writes.recordFirstPayment).toBeUndefined();
  });

  it("a replay calls the same RPC, which books one payment (the RPC dedupes); its alert is the same one again", async () => {
    const h = harness({
      stripe: stripeFor(invoice()),
      firstPayment: { recorded: false, reason: "duplicate", paymentId: "pay-1" },
      setupFee: { id: "d4-1", state: "eligible", holdReason: null, paymentId: "pay-1" },
    });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment).toHaveLength(2);
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid", "new_business_paid"]);
  });
});

describe("Q144 a dispute handled before the first payment is saved", () => {
  const paid = { payload: payload({ event_type: "invoice.paid", object_id: "in_1" }) };
  const disputed = { payload: payload({ event_type: "charge.dispute.created", object_id: "dp_1", charge_id: "ch_1", customer_id: null }) };

  /** The two database functions as they behave: only a saved payment can be marked, and a second save is a duplicate. */
  function world(hasDispute: () => Promise<boolean>) {
    const h = harness({
      setupFee: { id: "d4-1", state: "eligible", holdReason: null, paymentId: "pay-1" },
      stripe: {
        invoices: { retrieve: async () => invoice() },
        subscriptions: { retrieve: async () => sub() },
        // An inquiry, or a dispute since closed: the charge itself does not say disputed, Stripe's dispute list does.
        charges: { retrieve: async () => charge({ disputed: false }), hasDispute },
      },
    });
    const payment: { row: { chargeId: string | null; disputed: boolean } | null } = { row: null };
    h.deps.store.recordFirstPayment = async (a) => {
      if (payment.row) return { recorded: false, reason: "duplicate", paymentId: "pay-1" };
      payment.row = { chargeId: a.chargeId, disputed: false };
      return { recorded: true, paymentId: "pay-1", d4: "created", d4Id: "d4-1", d4State: "eligible" };
    };
    h.deps.store.holdForDispute = async (customerId, chargeId) => {
      if (customerId !== "cus_A" || payment.row?.chargeId !== chargeId) return { applied: false, held: false, reason: "unknown_payment" };
      payment.row.disputed = true;
      return { applied: true, held: true };
    };
    return { h, payment };
  }

  it("is marked when the payment is saved, and stays marked when both events come again", async () => {
    const { h, payment } = world(async () => true);
    await handleStripeInboxRow(disputed, h.deps);
    expect(payment.row).toBeNull();
    await handleStripeInboxRow(paid, h.deps);
    expect(payment.row).toEqual({ chargeId: "ch_1", disputed: true });
    await handleStripeInboxRow(paid, h.deps);
    await handleStripeInboxRow(disputed, h.deps);
    expect(payment.row).toEqual({ chargeId: "ch_1", disputed: true });
  });

  it("a dispute that lands while the payment is being saved is marked too: Stripe is asked after the save", async () => {
    const { h, payment } = world(async () => payment.row !== null);
    await handleStripeInboxRow(paid, h.deps);
    expect(payment.row?.disputed).toBe(true);
  });

  it("a failed dispute lookup loses no alert and is retried: the replay marks the payment", async () => {
    let calls = 0;
    const { h, payment } = world(async () => {
      if (++calls === 1) throw new Error("stripe down");
      return true;
    });
    await expect(handleStripeInboxRow(paid, h.deps)).rejects.toThrow("stripe down");
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid"]);
    expect(payment.row?.disputed).toBe(false);
    await handleStripeInboxRow(paid, h.deps);
    expect(payment.row?.disputed).toBe(true);
  });

  it("a payment with no dispute is not marked", async () => {
    const { h, payment } = world(async () => false);
    await handleStripeInboxRow(paid, h.deps);
    expect(payment.row).toEqual({ chargeId: "ch_1", disputed: false });
  });
});

describe("Q98 a replay of a recorded first payment raises the alerts a crash may have lost", () => {
  const stripeFor = (inv: StripeInvoice) => ({
    invoices: { retrieve: async () => inv },
    subscriptions: { retrieve: async () => sub() },
    charges: { retrieve: async () => charge() },
  });
  const duplicate: FirstPaymentAnswer = { recorded: false, reason: "duplicate", paymentId: "pay-1" };
  const row = (over: Partial<SetupFeeRow> = {}): SetupFeeRow => ({ id: "d4-1", state: "eligible", holdReason: null, paymentId: "pay-1", ...over });

  it("a replay after a crash between the payment record and its alerts raises the staff alert", async () => {
    const h = harness({
      stripe: stripeFor(invoice()),
      firstPayment: (n) => (n === 0 ? { recorded: true, paymentId: "pay-1", d4: "created", d4Id: "d4-1", d4State: "eligible" } : duplicate),
      setupFee: row(),
    });
    // Run 1: the process dies when the alert is raised (the context is built directly).
    await expect(
      recordFirstPaymentForInvoice({ ...h.deps, alert: () => { throw new Error("crash"); } }, "in_1"),
    ).rejects.toThrow("crash");
    expect(h.alerts).toEqual([]);
    // Run 2: the inbox row is claimed again and the RPC answers duplicate.
    const out = await recordFirstPaymentForInvoice(h.deps, "in_1");
    expect(out.outcome).toBe("duplicate");
    expect(h.alerts).toEqual([{ kind: "new_business_paid", ids: { tenant_id: TENANT_A } }]);
  });

  const cases: Array<{ name: string; first: FirstPaymentAnswer; row: SetupFeeRow | null; inv?: Partial<StripeInvoice>; expected: BillingAlertKind[] }> = [
    { name: "D4 eligible", first: { recorded: true, paymentId: "pay-1", d4: "created", d4Id: "d4-1", d4State: "eligible" }, row: row(), expected: ["new_business_paid"] },
    { name: "not offered", first: { recorded: true, paymentId: "pay-1", d4: "created", d4Id: "d4-1", d4State: "not_offered" }, row: row({ state: "not_offered" }), expected: ["new_business_paid"] },
    {
      name: "held, setup mismatch",
      first: { recorded: true, paymentId: "pay-1", d4: "created", d4Id: "d4-1", d4State: "held", d4HoldReason: "setup_mismatch" },
      row: row({ state: "held", holdReason: "setup_mismatch" }),
      expected: ["setup_fee_held", "new_business_paid"],
    },
    {
      name: "held, setup line missing: never new_business_paid",
      first: { recorded: true, paymentId: "pay-1", d4: "created", d4Id: "d4-1", d4State: "held", d4HoldReason: "setup_line_missing" },
      row: row({ state: "held", holdReason: "setup_line_missing" }),
      expected: ["setup_fee_held", "setup_line_missing"],
    },
    {
      name: "currency mismatch, no D4 row",
      first: { recorded: true, paymentId: "pay-1", d4: "none", reason: "currency_mismatch" },
      row: null,
      inv: { currency: "eur" },
      expected: ["currency_mismatch", "new_business_paid"],
    },
    {
      // A replay whose D4 row is absent and whose currency differs is read as a currency mismatch: accepted edge.
      name: "the D4 row belongs to an earlier payment",
      first: { recorded: true, paymentId: "pay-1", d4: "exists", d4Id: "d4-0", d4State: "eligible" },
      row: row({ id: "d4-0", paymentId: "pay-0" }),
      expected: ["new_business_paid"],
    },
  ];
  it.each(cases)("a replay raises exactly the first run's alerts, with the same ids: $name", async (c) => {
    const h = harness({
      stripe: stripeFor(invoice(c.inv)),
      firstPayment: (n) => (n === 0 ? c.first : duplicate),
      setupFee: c.row,
    });
    await recordFirstPaymentForInvoice(h.deps, "in_1");
    const first = [...h.alerts];
    expect(first.map((a) => a.kind)).toEqual(c.expected);
    h.alerts.length = 0;
    await recordFirstPaymentForInvoice(h.deps, "in_1");
    expect(h.alerts).toEqual(first);
  });

  it("a replay after the hold was released follows the row as it is now: no setup_fee_held", async () => {
    const h = harness({ stripe: stripeFor(invoice()), firstPayment: duplicate, setupFee: row({ state: "approved", holdReason: null }) });
    await recordFirstPaymentForInvoice(h.deps, "in_1");
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid"]);
  });

  it("a replay whose D4 read fails raises nothing and throws, so the row is retried", async () => {
    const h = harness({ stripe: stripeFor(invoice()), firstPayment: duplicate, setupFee: new Error("billing_read_failed") });
    await expect(recordFirstPaymentForInvoice(h.deps, "in_1")).rejects.toThrow("billing_read_failed");
    expect(h.alerts).toEqual([]);
  });

  it("a duplicate answer without a payment id throws and raises nothing", async () => {
    const h = harness({ stripe: stripeFor(invoice()), firstPayment: { recorded: false, reason: "duplicate" }, setupFee: row() });
    await expect(recordFirstPaymentForInvoice(h.deps, "in_1")).rejects.toThrow();
    expect(h.alerts).toEqual([]);
  });

  it("no D4 row and matching currencies is an unknown state: it throws, never guesses an alert", async () => {
    const h = harness({ stripe: stripeFor(invoice()), firstPayment: duplicate, setupFee: null });
    await expect(recordFirstPaymentForInvoice(h.deps, "in_1")).rejects.toThrow();
    expect(h.alerts).toEqual([]);
  });

  it("the store maps the RPC's payment_id and reads the business's one setup fee row", async () => {
    const rpc = async () => ({ data: { recorded: false, reason: "duplicate", payment_id: "pay-1", d4: "exists" }, error: null });
    const seen: Array<[string, unknown]> = [];
    const query = {
      select: () => query,
      eq: (c: string, v: unknown) => (seen.push([c, v]), query),
      maybeSingle: async () => ({ data: { id: "d4-1", state: "held", hold_reason: "setup_mismatch", payment_id: "pay-1" }, error: null }),
    };
    const store = createBillingEventStore({ rpc, from: () => query } as unknown as SupabaseClient);
    const out = await store.recordFirstPayment({
      customerId: "cus_A", subscriptionId: "sub_1", invoiceId: "in_1", paymentIntentId: null, chargeId: null, currency: "usd",
      setupLineCents: null, setupSubtotalCents: null, setupTaxCents: 0, capturedCents: 100, refundedCents: 0, paidAt: "2026-12-11T00:00:00.000Z",
    });
    expect(out).toMatchObject({ recorded: false, reason: "duplicate", paymentId: "pay-1" });
    expect(await store.setupFeeRow(TENANT_A)).toEqual({ id: "d4-1", state: "held", holdReason: "setup_mismatch", paymentId: "pay-1" });
    expect(seen).toEqual([["tenant_id", TENANT_A]]);
  });
});

describe("Q99 trial: the setup item and the trial's ends", () => {
  const trialEnd = Math.floor(NOW / 1000) + 7 * 86_400;
  const trialing = (over: Partial<StripeSubscription> = {}) => sub({ status: "trialing", trialEnd, metadata: { checkout_setup_price: "price_setup1" }, ...over });
  const session = (over: Partial<StripeInboxPayload> = {}) =>
    payload({ event_type: "checkout.session.completed", object_id: "cs_test_1", subscription_id: "sub_1", client_reference_id: TENANT_A, payment_status: "no_payment_required", ...over });
  const ours = { id: "ii_setup", customerId: "cus_A", amountCents: 45_600, currency: "usd", invoiceId: null, metadata: { setup_for_subscription: "sub_1" } };

  // Q119: the Checkout recorded 45_600; the plan row and its Price may have moved on since.
  const prices: Record<string, StripePrice> = {
    price_setup1: { id: "price_setup1", active: true, currency: "usd", unitAmountCents: 45_600, type: "one_time", recurringInterval: null, recurringIntervalCount: null },
    price_setup2: { id: "price_setup2", active: true, currency: "usd", unitAmountCents: 60_000, type: "one_time", recurringInterval: null, recurringIntervalCount: null },
  };
  const setupPrice = async () => prices.price_setup1!;
  const repriced = { ...plan, setupPriceId: "price_setup2", setupCents: 60_000 };

  it("a trial session (no_payment_required) applies the trialing subscription and makes ONE setup item priced by the plan's setup Price", async () => {
    const h = harness({
      stripe: {
        subscriptions: { retrieve: async () => trialing() },
        prices: { retrieve: setupPrice },
        invoiceItems: { list: async () => [], createForPrice: async () => ours },
      },
    });
    expect(await handleStripeInboxRow({ payload: session() }, h.deps)).toBe(TENANT_A);
    expect(h.writes.applySubscription?.[0]).toMatchObject({ status: "trialing" });
    const created = h.fake.callsOf("invoiceItems.createForPrice");
    expect(created).toHaveLength(1);
    expect(created[0]!.args).toEqual([
      { customerId: "cus_A", subscriptionId: "sub_1", priceId: "price_setup1", metadata: { setup_for_subscription: "sub_1" } },
      { idempotencyKey: "setupitem:sub_1" },
    ]);
    expect(h.alerts).toEqual([]);
  });

  it("delivered again (the item is already there, pending or invoiced) makes no second item and no alert", async () => {
    for (const existing of [ours, { ...ours, invoiceId: "in_9" }]) {
      const h = harness({
        stripe: { subscriptions: { retrieve: async () => trialing() }, invoiceItems: { list: async () => [existing] } },
      });
      await handleStripeInboxRow({ payload: session() }, h.deps);
      expect(h.fake.callsOf("invoiceItems.createForPrice")).toHaveLength(0);
      expect(h.alerts).toEqual([]);
    }
  });

  it("an item of another subscription or the overage key does not count as this one's setup item", async () => {
    const other = { ...ours, id: "ii_o", metadata: { setup_for_subscription: "sub_other" } };
    const overage = { ...ours, id: "ii_p", metadata: { period_id: PERIOD } };
    const h = harness({
      stripe: { subscriptions: { retrieve: async () => trialing() }, prices: { retrieve: setupPrice }, invoiceItems: { list: async () => [other, overage], createForPrice: async () => ours } },
    });
    await handleStripeInboxRow({ payload: session() }, h.deps);
    expect(h.fake.callsOf("invoiceItems.createForPrice")).toHaveLength(1);
  });

  it("a subscription with no trial (trial_days 0) makes no item and raises no alert, whatever its status", async () => {
    for (const status of ["trialing", "active"]) {
      const h = harness({ stripe: { subscriptions: { retrieve: async () => sub({ status, trialEnd: null }) } } });
      await handleStripeInboxRow({ payload: session() }, h.deps);
      expect(h.fake.callsOf("invoiceItems.list")).toHaveLength(0);
      expect(h.fake.callsOf("invoiceItems.createForPrice")).toHaveLength(0);
      expect(h.alerts).toEqual([]);
    }
  });

  it("under an hour left, or no longer trialing: no item, one setup_item_late alert", async () => {
    for (const late of [trialing({ trialEnd: Math.floor(NOW / 1000) + 1_800 }), trialing({ status: "active" })]) {
      const h = harness({ stripe: { subscriptions: { retrieve: async () => late }, invoiceItems: { list: async () => [] } } });
      await handleStripeInboxRow({ payload: session() }, h.deps);
      expect(h.fake.callsOf("invoiceItems.createForPrice")).toHaveLength(0);
      expect(h.alerts).toEqual([{ kind: "setup_item_late", ids: { tenant_id: TENANT_A, subscription_id: "sub_1" } }]);
    }
  });

  it("a plan with no setup fee makes no item", async () => {
    const free = parsePlanRow({ ...plan, code: "test_plan", currency: "usd", monthly_price_id: "price_monthly1", setup_price_id: null, portal_configuration_id: null, monthly_cents: 12_300, setup_cents: 0, allowance_minutes: 100, overage_cents_per_minute: 10, alert_thresholds: [80, 100], grace_days: 7, rounding: "period_ceil", min_real_call_seconds: 10, refund_window_hours: 336, settle_hours: 2, refund_mode: "approve", auto_approve_after_hours: 72, overage_mode: "off", cancel_after_refund: false, second_setup_fee: false, excluded_dispositions: [] });
    const h = harness({ plan: free, checkoutSetupCents: 0, stripe: { subscriptions: { retrieve: async () => trialing() } } });
    await handleStripeInboxRow({ payload: session() }, h.deps);
    expect(h.fake.callsOf("invoiceItems.list")).toHaveLength(0);
    expect(h.alerts).toEqual([]);
  });

  it("a Stripe error while creating the item throws so the inbox retries, with no alert", async () => {
    const h = harness({
      stripe: {
        subscriptions: { retrieve: async () => trialing() },
        prices: { retrieve: setupPrice },
        invoiceItems: { list: async () => [], createForPrice: async () => { throw new StripeApiError("api_connection_error", 500); } },
      },
    });
    await expect(handleStripeInboxRow({ payload: session() }, h.deps)).rejects.toBeInstanceOf(StripeApiError);
    expect(h.alerts).toEqual([]);
  });

  it("a subscription of another customer is refused, with nothing created", async () => {
    const h = harness({ customers: { cus_A: TENANT_A, cus_B: TENANT_B }, stripe: { subscriptions: { retrieve: async () => trialing({ customerId: "cus_B" }) } } });
    await expect(handleStripeInboxRow({ payload: session() }, h.deps)).rejects.toBeInstanceOf(BillingPermanentError);
  });

  it("a paid session (no trial) neither lists nor makes setup items", async () => {
    const h = harness({ stripe: { subscriptions: { retrieve: async () => sub() } } });
    await handleStripeInboxRow({ payload: session({ payment_status: "paid" }) }, h.deps);
    expect(h.fake.callsOf("invoiceItems.list")).toHaveLength(0);
  });

  it("an unpaid session still does nothing", async () => {
    const h = harness({});
    await handleStripeInboxRow({ payload: session({ payment_status: "unpaid" }) }, h.deps);
    expect(h.fake.calls).toHaveLength(0);
  });

  const deleted = () => payload({ event_type: "customer.subscription.deleted", object_id: "sub_1" });
  const held = [{ id: "row1", stripe_subscription_id: "sub_1", status: "canceled" }];
  const billedItem = { ...ours, id: "ii_billed", invoiceId: "in_9" };
  const otherItem = { ...ours, id: "ii_other", invoiceId: "in_8", metadata: { setup_for_subscription: "sub_other" } };
  const invoiceWith = (status: string) => invoice({ id: "in_9", status, billingReason: "subscription_cycle", amountPaidCents: 0, paidAt: null, payments: null });

  it("a trial deleted before it ever paid deletes its pending setup item, never another subscription's", async () => {
    const deletedIds: string[] = [];
    const h = harness({
      held,
      stripe: {
        subscriptions: { retrieve: async () => sub({ status: "canceled" }) },
        invoiceItems: { list: async () => [ours, { ...ours, id: "ii_p2", metadata: { setup_for_subscription: "sub_other" } }], delete: async (id: string) => void deletedIds.push(id) },
      },
    });
    await handleStripeInboxRow({ payload: deleted() }, h.deps);
    expect(deletedIds).toEqual(["ii_setup"]);
    expect(h.writes.recordFirstPayment).toBeUndefined();
  });

  it("a trial deleted with no counted payment voids the open trial-end invoice that carries its setup item, once", async () => {
    let status = "open";
    const h = harness({
      held,
      stripe: {
        subscriptions: { retrieve: async () => sub({ status: "canceled" }) },
        invoiceItems: { list: async () => [billedItem, otherItem] },
        invoices: { retrieve: async () => invoiceWith(status), void: async () => void (status = "void") },
      },
    });
    await handleStripeInboxRow({ payload: deleted() }, h.deps);
    expect(h.fake.callsOf("invoices.void").map((c) => c.args)).toEqual([["in_9"]]);
    // The same event delivered again finds the invoice void and sends nothing.
    await handleStripeInboxRow({ payload: deleted() }, h.deps);
    expect(h.fake.callsOf("invoices.void")).toHaveLength(1);
  });

  it("a paid invoice, or a subscription with a counted payment, is never voided; a draft loses only the setup item", async () => {
    const paid = harness({
      held,
      stripe: { subscriptions: { retrieve: async () => sub({ status: "canceled" }) }, invoiceItems: { list: async () => [billedItem] }, invoices: { retrieve: async () => invoiceWith("paid") } },
    });
    await handleStripeInboxRow({ payload: deleted() }, paid.deps);
    expect(paid.fake.callsOf("invoices.void")).toHaveLength(0);

    const counted = harness({
      held,
      paid: true,
      stripe: { subscriptions: { retrieve: async () => sub({ status: "canceled" }) }, invoiceItems: { list: async () => [billedItem] } },
    });
    await handleStripeInboxRow({ payload: deleted() }, counted.deps);
    expect(counted.fake.calls.map((c) => c.op)).toEqual(["subscriptions.retrieve", "invoiceItems.list"]);

    const draftDeletes: string[] = [];
    const draft = harness({
      held,
      stripe: {
        subscriptions: { retrieve: async () => sub({ status: "canceled" }) },
        invoiceItems: { list: async () => [billedItem], delete: async (id: string) => void draftDeletes.push(id) },
        invoices: { retrieve: async () => invoiceWith("draft") },
      },
    });
    await handleStripeInboxRow({ payload: deleted() }, draft.deps);
    expect(draft.fake.callsOf("invoices.void")).toHaveLength(0);
    expect(draftDeletes).toEqual(["ii_billed"]);
  });

  it("an uncollectible invoice of the subscription is voided too; another subscription's invoice never is", async () => {
    const run = async (status: string, subscriptionId: string) => {
      const h = harness({
        held,
        stripe: {
          subscriptions: { retrieve: async () => sub({ status: "canceled" }) },
          invoiceItems: { list: async () => [billedItem] },
          invoices: { retrieve: async () => ({ ...invoiceWith(status), subscriptionId }), void: async () => undefined },
        },
      });
      await handleStripeInboxRow({ payload: deleted() }, h.deps);
      return h.fake.callsOf("invoices.void").length;
    };
    expect(await run("uncollectible", "sub_1")).toBe(1);
    expect(await run("open", "sub_other")).toBe(0);
    expect(await run("void", "sub_1")).toBe(0);
  });

  it("a failed void throws so the inbox retries", async () => {
    const h = harness({
      held,
      stripe: {
        subscriptions: { retrieve: async () => sub({ status: "canceled" }) },
        invoiceItems: { list: async () => [billedItem] },
        invoices: { retrieve: async () => invoiceWith("open"), void: async () => { throw new StripeApiError("api_connection_error", 500); } },
      },
    });
    await expect(handleStripeInboxRow({ payload: deleted() }, h.deps)).rejects.toBeInstanceOf(StripeApiError);
  });

  it("trial_days 0: a deleted subscription costs the one item list it always did, and no payment read", async () => {
    const h = harness({
      held,
      stripe: { subscriptions: { retrieve: async () => sub({ status: "canceled", trialEnd: null }) }, invoiceItems: { list: async () => [] } },
    });
    await handleStripeInboxRow({ payload: deleted() }, h.deps);
    expect(h.fake.calls.map((c) => c.op)).toEqual(["subscriptions.retrieve", "invoiceItems.list"]);
    expect(h.writes.hasCountedPayment).toBeUndefined();
  });

  it("the setup item is owed by the recorded Checkout terms, not by the plan alone", async () => {
    const run = async (checkoutSetupCents: number, setupCents: number) => {
      const p = parsePlanRow({ ...plan, code: "test_plan", currency: "usd", monthly_price_id: "price_monthly1", setup_price_id: "price_setup1", portal_configuration_id: null, monthly_cents: 12_300, setup_cents: setupCents, allowance_minutes: 100, overage_cents_per_minute: 10, alert_thresholds: [80, 100], grace_days: 7, rounding: "period_ceil", min_real_call_seconds: 10, refund_window_hours: 336, settle_hours: 2, refund_mode: "approve", auto_approve_after_hours: 72, overage_mode: "off", cancel_after_refund: false, second_setup_fee: false, excluded_dispositions: [] });
      const h = harness({ plan: p, checkoutSetupCents, stripe: { subscriptions: { retrieve: async () => trialing() }, prices: { retrieve: setupPrice }, invoiceItems: { list: async () => [], createForPrice: async () => ours } } });
      await handleStripeInboxRow({ payload: session() }, h.deps);
      return h.fake.callsOf("invoiceItems.createForPrice").length;
    };
    expect(await run(45_600, 0)).toBe(1); // the Checkout sent a setup fee the plan row no longer shows
    expect(await run(0, 45_600)).toBe(0); // a returning business: no setup fee was sent, none is owed
  });

  it("under three hours left is already late: no item, one setup_item_late alert", async () => {
    const h = harness({ stripe: { subscriptions: { retrieve: async () => trialing({ trialEnd: Math.floor(NOW / 1000) + 2 * 3_600 }) }, invoiceItems: { list: async () => [] } } });
    await handleStripeInboxRow({ payload: session() }, h.deps);
    expect(h.fake.callsOf("invoiceItems.createForPrice")).toHaveLength(0);
    expect(h.alerts.map((a) => a.kind)).toEqual(["setup_item_late"]);
  });

  const reconcileStore = (status: string, periodStart: string, created = "2026-12-01T00:00:00.000Z") => ({
    listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }],
    putState: async () => undefined,
    listSubscriptionSummaries: async () => [{ id: "44444444-4444-4444-8444-444444444444", stripe_subscription_id: "sub_1", status, created_at: created, current_period_start: periodStart, payment: null }],
    deadStripeRows: async () => [],
    heartbeatOf: async () => new Date(NOW).toISOString(),
  });

  it("a lost checkout.session.completed: the sweep makes the trialing subscription's setup item from the recorded terms, once", async () => {
    const h = harness({
      checkoutSetupCents: 45_600,
      stripe: {
        subscriptions: { list: async () => [trialing()], retrieve: async () => trialing() },
        invoices: { list: async () => [] },
        prices: { retrieve: setupPrice },
        invoiceItems: { list: async () => [], createForPrice: async () => ours },
      },
    });
    const result = await runBillingReconcile({ store: reconcileStore("trialing", new Date(NOW).toISOString()), event: h.deps, alert: h.deps.alert, now: () => NOW });
    expect(h.fake.callsOf("invoiceItems.createForPrice")).toHaveLength(1);
    expect(result.failed).toBe(0);
  });

  /** A lost checkout event: only the sweep runs. `charged` is the amount of every setup item Stripe was asked for. */
  function lostCheckout(row: typeof plan, price: (id: string) => StripePrice = (id) => prices[id]!) {
    const charged: Array<number | null> = [];
    const items: Array<typeof ours> = [];
    const h = harness({
      plan: row,
      checkoutSetupCents: 45_600,
      stripe: {
        subscriptions: { list: async () => [trialing()], retrieve: async () => trialing() },
        invoices: { list: async () => [] },
        prices: { retrieve: async (id: string) => price(id) },
        invoiceItems: {
          list: async () => [...items],
          createForPrice: async (p: { priceId: string }) => {
            charged.push(price(p.priceId).unitAmountCents);
            items.push(ours);
            return ours;
          },
        },
      },
    });
    const sweep = () => runBillingReconcile({ store: reconcileStore("trialing", new Date(NOW).toISOString()), event: h.deps, alert: h.deps.alert, now: () => NOW });
    return { h, charged, sweep };
  }
  const mismatch = { kind: "setup_item_late", ids: { tenant_id: TENANT_A, subscription_id: "sub_1", reason: "price_mismatch" } };

  it("Q119: the setup Price changed after Checkout and the event was lost: the new amount is never charged, staff are told", async () => {
    const w = lostCheckout(repriced);
    expect((await w.sweep()).failed).toBe(0);
    await w.sweep();
    expect(w.charged).toEqual([]);
    // The same ids every time: one alert row per key.
    expect(w.h.alerts).toEqual([mismatch, mismatch]);
  });

  it("Q119: a lost or delayed checkout event at the same price charges the recorded amount once, and a later price change adds nothing", async () => {
    const w = lostCheckout(plan);
    await w.sweep();
    await w.sweep();
    await handleStripeInboxRow({ payload: session() }, w.h.deps);
    w.h.deps.store.planForSubscription = async () => repriced;
    await w.sweep();
    expect(w.charged).toEqual([45_600]);
    expect(w.h.fake.callsOf("prices.retrieve")).toHaveLength(1);
    expect(w.h.alerts).toEqual([]);
  });

  it("Q119: once the plan row names the agreed price again, the next sweep makes the item", async () => {
    const w = lostCheckout(repriced);
    await w.sweep();
    w.h.deps.store.planForSubscription = async () => plan;
    await w.sweep();
    expect(w.charged).toEqual([45_600]);
  });

  it("Q119: a lower amount, another currency, an archived or recurring Price, or no setup Price at all: nothing is charged", async () => {
    const agreed = prices.price_setup1!;
    const wrong: Array<Partial<StripePrice>> = [{ unitAmountCents: 100 }, { currency: "eur" }, { active: false }, { type: "recurring" }, { unitAmountCents: null }];
    const worlds = [...wrong.map((over) => lostCheckout(plan, () => ({ ...agreed, ...over }))), lostCheckout({ ...plan, setupPriceId: null, setupCents: 0 })];
    for (const w of worlds) {
      await w.sweep();
      expect(w.charged).toEqual([]);
      expect(w.h.alerts).toEqual([mismatch]);
    }
  });

  it("Q119: no recorded amount (null in the database) charges nothing and reads no Price", async () => {
    const w = lostCheckout(repriced);
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { checkout_setup_cents: null }, error: null }) };
    w.h.deps.store.checkoutSetupCents = createBillingEventStore({ from: () => query } as unknown as SupabaseClient).checkoutSetupCents;
    await w.sweep();
    expect(w.charged).toEqual([]);
    expect(w.h.fake.callsOf("prices.retrieve")).toHaveLength(0);
    expect(w.h.alerts).toEqual([]);
  });

  it("trial_days 0: the sweep never reads setup terms or items for an active subscription", async () => {
    const h = harness({
      stripe: { subscriptions: { list: async () => [sub()], retrieve: async () => sub() }, invoices: { list: async () => [] } },
    });
    await runBillingReconcile({ store: reconcileStore("active", "2026-12-01T00:00:00.000Z"), event: h.deps, alert: h.deps.alert, now: () => NOW });
    expect(h.fake.calls.map((c) => c.op)).toEqual(["subscriptions.list", "subscriptions.retrieve", "invoices.list"]);
    expect(h.writes.checkoutSetupCents).toBeUndefined();
  });

  it("trialing to active: the subscription update applies, and the $0 trial invoice then the day-7 invoice record ONE first payment and ONE staff alert", async () => {
    const day7 = invoice({ id: "in_7", billingReason: "subscription_cycle" });
    const zero = invoice({ id: "in_0", amountPaidCents: 0, lines: [] });
    const h = harness({
      stripe: {
        subscriptions: { retrieve: async () => sub({ status: "active", trialEnd }) },
        invoices: { retrieve: async (id: string) => (id === "in_7" ? day7 : zero) },
        charges: { retrieve: async () => charge() },
      },
    });
    await handleStripeInboxRow({ payload: payload({ event_type: "customer.subscription.updated" }) }, h.deps);
    expect(h.writes.applySubscription?.[0]).toMatchObject({ status: "active" });
    await handleStripeInboxRow({ payload: payload({ event_type: "invoice.paid", object_id: "in_0" }) }, h.deps);
    expect(h.writes.recordFirstPayment).toBeUndefined();
    await handleStripeInboxRow({ payload: payload({ event_type: "invoice.paid", object_id: "in_7" }) }, h.deps);
    expect(h.writes.recordFirstPayment).toHaveLength(1);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ invoiceId: "in_7", capturedCents: 57_900, setupLineCents: 45_600 });
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid"]);
  });

  it("trialing to past_due: the webhook and then the sweep raise payment_failed under one dedupe key", async () => {
    const failed = invoice({ id: "in_7", status: "open", billingReason: "subscription_cycle", amountPaidCents: 0, paidAt: null, payments: null });
    const h = harness({
      stripe: {
        invoices: { retrieve: async () => failed, list: async () => [failed] },
        subscriptions: { retrieve: async () => sub({ status: "past_due", trialEnd }), list: async () => [sub({ status: "past_due", trialEnd })] },
      },
    });
    await handleStripeInboxRow({ payload: payload({ event_type: "invoice.payment_failed", object_id: "in_7" }) }, h.deps);
    expect(h.alerts.map((a) => a.kind)).toEqual(["payment_failed"]);
    const summary = { id: "44444444-4444-4444-8444-444444444444", stripe_subscription_id: "sub_1", status: "past_due", created_at: "2026-12-01T00:00:00.000Z", current_period_start: "2026-12-08T00:00:00.000Z", payment: null };
    const store = { listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }], putState: async () => undefined, listSubscriptionSummaries: async () => [summary], deadStripeRows: async () => [], heartbeatOf: async () => new Date(NOW).toISOString() };
    await runBillingReconcile({ store, event: h.deps, alert: h.deps.alert, now: () => NOW });
    expect(h.alerts.map((a) => a.kind)).toEqual(["payment_failed", "payment_failed"]);
    expect(new Set(h.alerts.map((a) => notificationForAlert(a.kind, a.ids).dedupeKey)).size).toBe(1);
  });

  it("an active subscription whose trial just ended is not 'first payment missing' within three hours, and is after them", async () => {
    const run = async (periodStart: string) => {
      const h = harness({
        stripe: {
          invoices: { list: async () => [invoice({ id: "in_7", status: "open", billingReason: "subscription_cycle", amountPaidCents: 0, paidAt: null })] },
          subscriptions: { list: async () => [sub()], retrieve: async () => sub() },
        },
      });
      const summary = { id: "44444444-4444-4444-8444-444444444444", stripe_subscription_id: "sub_1", status: "active", created_at: "2026-12-01T00:00:00.000Z", current_period_start: periodStart, payment: null };
      const store = { listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }], putState: async () => undefined, listSubscriptionSummaries: async () => [summary], deadStripeRows: async () => [], heartbeatOf: async () => new Date(NOW).toISOString() };
      await runBillingReconcile({ store, event: h.deps, alert: h.deps.alert, now: () => NOW });
      return h.alerts.filter((a) => a.kind === "first_payment_missing");
    };
    expect(await run(new Date(NOW - 10 * 60_000).toISOString())).toEqual([]);
    expect(await run(new Date(NOW - 2 * 3_600_000).toISOString())).toEqual([]);
    expect(await run(new Date(NOW - 4 * 3_600_000).toISOString())).toHaveLength(1);
  });

  it("with no trial (the period began before our row) the wait stays one hour", async () => {
    const h = harness({
      stripe: { invoices: { list: async () => [] }, subscriptions: { list: async () => [sub()], retrieve: async () => sub() } },
    });
    const at = new Date(NOW - 2 * 3_600_000).toISOString();
    await runBillingReconcile({ store: reconcileStore("active", at, at), event: h.deps, alert: h.deps.alert, now: () => NOW });
    expect(h.alerts.map((a) => a.kind)).toEqual(["first_payment_missing"]);
  });
});

describe("Q142 a trial set to end is never charged the pending setup fee", () => {
  const trialEnd = Math.floor(NOW / 1000) + 7 * 86_400;
  type Item = Awaited<ReturnType<EventDeps["stripe"]["invoiceItems"]["list"]>>[number];
  const item = (id: string, over: Partial<Item> = {}): Item => ({ id, customerId: "cus_A", amountCents: 45_600, currency: "usd", invoiceId: null, metadata: { setup_for_subscription: "sub_1" }, ...over });

  /** Stripe's items with its key memory: a repeated key answers with the first response, even when that item is gone. */
  function world(over: Partial<StripeSubscription> = {}, start: Item[] = [], opts: Parameters<typeof harness>[0] = {}) {
    let state = sub({ status: "trialing", trialEnd, currentPeriodEnd: trialEnd, metadata: { checkout_setup_price: "price_setup1" }, ...over });
    const items = [...start];
    const byKey = new Map<string, Item>();
    const h = harness({
      ...opts,
      stripe: {
        subscriptions: { retrieve: async () => state, list: async () => [state] },
        invoices: { list: async () => [] },
        prices: { retrieve: async () => ({ id: "price_setup1", active: true, currency: "usd", unitAmountCents: 45_600, type: "one_time" as const, recurringInterval: null, recurringIntervalCount: null }) },
        invoiceItems: {
          list: async () => [...items],
          delete: async (id: string) => {
            const at = items.findIndex((i) => i.id === id);
            if (at < 0) throw new StripeApiError("resource_missing", 404);
            items.splice(at, 1);
          },
          createForPrice: async (_p: unknown, key: { idempotencyKey: string }) => {
            const first = byKey.get(key.idempotencyKey);
            if (first) return { ...first, replayed: true };
            const made = item(`ii_${byKey.size + 1}`);
            byKey.set(key.idempotencyKey, made);
            items.push(made);
            return made;
          },
        },
      },
    });
    const store: ReconcileStore = {
      listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }],
      putState: async () => undefined,
      listSubscriptionSummaries: async () => [{ id: PERIOD, stripe_subscription_id: "sub_1", status: state.status, created_at: new Date(NOW).toISOString(), current_period_start: new Date(NOW).toISOString(), payment: null }],
      deadStripeRows: async () => [],
      heartbeatOf: async () => new Date(NOW).toISOString(),
    };
    return {
      h,
      ids: () => items.map((i) => i.id),
      set: (next: Partial<StripeSubscription>) => void (state = { ...state, ...next }),
      updated: () => handleStripeInboxRow({ payload: payload({}) }, h.deps),
      sweep: () => runBillingReconcile({ store, event: h.deps, alert: h.deps.alert, now: () => NOW }),
    };
  }

  it("the cancel webhook deletes this subscription's pending setup item, and nothing else, with no alert", async () => {
    const others = [
      item("ii_other", { metadata: { setup_for_subscription: "sub_other" } }),
      item("ii_overage", { metadata: { usage_period_id: PERIOD } }),
      item("ii_billed", { invoiceId: "in_9" }),
    ];
    const w = world({ cancelAtPeriodEnd: true }, [item("ii_setup"), ...others]);
    expect(await w.updated()).toBe(TENANT_A);
    expect(w.ids()).toEqual(["ii_other", "ii_overage", "ii_billed"]);
    expect(w.h.alerts).toEqual([]);
    await w.updated();
    expect(w.ids()).toEqual(["ii_other", "ii_overage", "ii_billed"]);
  });

  it("the webhook was lost: the sweep deletes the item and makes no new one", async () => {
    const w = world({ cancelAtPeriodEnd: true }, [item("ii_setup")]);
    expect((await w.sweep()).failed).toBe(0);
    await w.sweep();
    expect(w.ids()).toEqual([]);
    expect(w.h.fake.callsOf("invoiceItems.createForPrice")).toHaveLength(0);
    expect(w.h.alerts).toEqual([]);
  });

  it("a late Checkout event for a trial already set to end makes no item and no alert", async () => {
    const w = world({ cancelAtPeriodEnd: true });
    await handleStripeInboxRow({ payload: payload({ event_type: "checkout.session.completed", object_id: "cs_test_1", subscription_id: "sub_1", client_reference_id: TENANT_A, payment_status: "no_payment_required" }) }, w.h.deps);
    expect(w.ids()).toEqual([]);
    expect(w.h.alerts).toEqual([]);
  });

  it.each([
    ["a running trial", {}],
    ["a paying plan that ends with its period", { status: "active", cancelAtPeriodEnd: true }],
  ])("%s: no item is listed or deleted", async (_name, over) => {
    const w = world(over, [item("ii_setup")]);
    await w.updated();
    expect(w.ids()).toEqual(["ii_setup"]);
    expect(w.h.fake.callsOf("invoiceItems.list")).toHaveLength(0);
  });

  it("an older state than the ledger holds deletes nothing", async () => {
    const w = world({ cancelAtPeriodEnd: true }, [item("ii_setup")], { applyResult: { applied: false, reason: "stale" } });
    await w.updated();
    expect(w.ids()).toEqual(["ii_setup"]);
  });

  it("a failed delete throws, so the inbox row is retried", async () => {
    const w = world({ cancelAtPeriodEnd: true }, [item("ii_setup")]);
    w.h.deps.stripe = createStrictStripeFake({
      subscriptions: { retrieve: async () => sub({ status: "trialing", trialEnd, cancelAtPeriodEnd: true }) },
      invoiceItems: { list: async () => [item("ii_setup")], delete: async () => { throw new StripeApiError("api_connection_error", 500); } },
    }).stripe;
    await expect(w.updated()).rejects.toThrow(StripeApiError);
  });

  it("a customer who cancels and keeps the plan, twice in one day, owes one setup item again", async () => {
    const w = world();
    await w.sweep();
    expect(w.ids()).toEqual(["ii_1"]);
    for (const next of ["ii_2", "ii_3"]) {
      w.set({ cancelAtPeriodEnd: true });
      await w.updated();
      expect(w.ids()).toEqual([]);
      w.set({ cancelAtPeriodEnd: false });
      await w.sweep();
      await w.sweep();
      expect(w.ids()).toEqual([next]);
    }
    expect(w.h.alerts).toEqual([]);
  });

  it("a replayed answer whose item still exists makes no second item", async () => {
    const w = world();
    await w.sweep();
    // Two runs at once: the second one listed before the first had made the item.
    const { subscriptions, invoices, prices, invoiceItems } = w.h.deps.stripe;
    let calls = 0;
    w.h.deps.stripe = createStrictStripeFake({
      subscriptions, invoices, prices,
      invoiceItems: { createForPrice: invoiceItems.createForPrice, list: async (p) => (calls++ === 0 ? [] : invoiceItems.list(p)) },
    }).stripe;
    await w.sweep();
    expect(calls).toBe(2);
    expect(w.ids()).toEqual(["ii_1"]);
  });
});

describe("Q129 the setup line is the one this customer agreed to, not the plan row of today", () => {
  const paid = payload({ event_type: "invoice.paid", object_id: "in_1" });
  const repriced = { ...plan, setupPriceId: "price_setup2", setupCents: 60_000 };
  const agreed = { checkout_setup_price: "price_setup1" };
  const monthly = invoice().lines[0]!;
  const setup = (over: Partial<StripeInvoice["lines"][number]> = {}) => ({ ...invoice().lines[1]!, ...over });
  const item = (id: string, forSub = "sub_1") => ({ id, customerId: "cus_A", amountCents: 45_600, currency: "usd", invoiceId: "in_1", metadata: { setup_for_subscription: forSub } });
  const world = (inv: StripeInvoice, over: Parameters<typeof harness>[0] = {}, items: ReturnType<typeof item>[] = []) =>
    harness({
      plan: repriced,
      checkoutSetupCents: 45_600,
      stripe: {
        invoices: { retrieve: async () => inv },
        subscriptions: { retrieve: async () => sub() },
        charges: { retrieve: async () => charge({ amountCapturedCents: inv.amountPaidCents }) },
        invoiceItems: { list: async () => items },
      },
      ...over,
    });

  it.each([
    ["the item was made from the agreed Price", "price_setup1", agreed],
    ["the item was made from another Price of the same amount", "price_setup_between", agreed],
    ["the trial's Checkout recorded no Price", "price_setup1", null],
  ])("price changed during a trial and the old Price billed: %s", async (_name, priceId, subscriptionMetadata) => {
    const inv = invoice({ billingReason: "subscription_cycle", subscriptionMetadata, lines: [monthly, setup({ priceId, invoiceItemId: "ii_setup" })] });
    const h = world(inv, {}, [item("ii_setup")]);
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ setupLineCents: 45_600, capturedCents: 57_900 });
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid"]);
  });

  it("price changed between a Checkout without a trial and its first payment: the old Price is the setup line, with no item list", async () => {
    const h = world(invoice({ subscriptionMetadata: agreed }));
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ setupLineCents: 45_600 });
    expect(h.fake.callsOf("invoiceItems.list")).toHaveLength(0);
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid"]);
  });

  it("an unrelated one-time line is not taken for the setup fee, whatever its amount or whose item it is", async () => {
    const inv = invoice({
      subscriptionMetadata: agreed,
      lines: [monthly, setup({ id: "il_x", priceId: "price_other", invoiceItemId: "ii_plain" }), setup({ id: "il_y", priceId: "price_other2", invoiceItemId: "ii_elsewhere" })],
    });
    const h = world(inv, { firstPayment: { recorded: true, d4: "created", d4Id: "d4-1", d4State: "held", d4HoldReason: "setup_line_missing" } }, [
      { ...item("ii_plain"), metadata: {} as { setup_for_subscription: string } },
      item("ii_elsewhere", "sub_other"),
    ]);
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ setupLineCents: null });
    expect(h.alerts.map((a) => a.kind)).toEqual(["setup_fee_held", "setup_line_missing"]);
  });

  const wrong = invoice({ subscriptionMetadata: agreed, amountPaidCents: 72_300, lines: [monthly, setup({ amountCents: 60_000, subtotalCents: 60_000 })] });

  it("hands the database the line before discount and tax, which it compares with the Checkout's amount (Q132)", async () => {
    const h = world(wrong);
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ setupLineCents: 60_000, setupSubtotalCents: 60_000 });

    const discounted = world(invoice({ subscriptionMetadata: agreed, amountPaidCents: 47_900, lines: [monthly, setup({ discountCents: 10_000 })] }));
    await handleStripeInboxRow({ payload: paid }, discounted.deps);
    expect(discounted.writes.recordFirstPayment?.[0]).toMatchObject({ setupLineCents: 35_600, setupSubtotalCents: 45_600 });
  });

  it("a replay takes the row as recorded, whatever a later Checkout has since written as the business's amount (Q132)", async () => {
    const h = world(invoice({ subscriptionMetadata: agreed }), {
      checkoutSetupCents: 60_000,
      firstPayment: { recorded: false, reason: "duplicate", paymentId: "pay-1" },
      setupFee: { id: "d4-1", state: "eligible", holdReason: null, paymentId: "pay-1" },
    });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid"]);
    expect(h.writes.checkoutSetupCents).toBeUndefined();
  });

  it("the old-Price event delivered twice records through the same path and raises the same alert, holding nothing", async () => {
    const h = world(invoice({ subscriptionMetadata: agreed }), {
      firstPayment: (n) => (n === 0 ? { recorded: true, paymentId: "pay-1", d4: "created", d4Id: "d4-1", d4State: "eligible" } : { recorded: false, reason: "duplicate", paymentId: "pay-1" }),
      setupFee: { id: "d4-1", state: "eligible", holdReason: null, paymentId: "pay-1" },
    });
    await handleStripeInboxRow({ payload: paid }, h.deps);
    await handleStripeInboxRow({ payload: paid }, h.deps);
    expect(h.writes.recordFirstPayment).toMatchObject([{ setupLineCents: 45_600 }, { setupLineCents: 45_600 }]);
    expect(h.alerts.map((a) => a.kind)).toEqual(["new_business_paid", "new_business_paid"]);
  });

  it("the store passes the line before discount to the database function (Q132)", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const store = createBillingEventStore({ rpc: async (name: string, args: Record<string, unknown>) => (calls.push([name, args]), { data: { recorded: true }, error: null }) } as unknown as SupabaseClient);
    await store.recordFirstPayment({ customerId: "cus_A", subscriptionId: "sub_1", invoiceId: "in_1", paymentIntentId: null, chargeId: null, currency: "usd", setupLineCents: 35_600, setupSubtotalCents: 45_600, setupTaxCents: 0, capturedCents: 47_900, refundedCents: 0, paidAt: new Date(NOW).toISOString() });
    expect(calls[0]).toMatchObject(["billing_record_first_payment", { p_setup_line_cents: 35_600, p_setup_subtotal_cents: 45_600 }]);
  });
});

describe("Q130 the trial's setup item is made only for a subscription our Checkout made", () => {
  const trialEnd = Math.floor(NOW / 1000) + 7 * 86_400;
  const handMade = sub({ id: "sub_hand", status: "trialing", trialEnd, metadata: {} });
  const summary = (id: string, status: string, payment: null | { charge_id: string | null; payment_intent_id: string | null; refund_state: string | null }) => ({
    id, stripe_subscription_id: id, status, created_at: "2026-12-01T00:00:00.000Z", current_period_start: new Date(NOW).toISOString(),
    payment: payment && { id: "pay-old", invoice_id: "in_old", currency: "usd", created_at: new Date(NOW).toISOString(), setup_line_cents: 45_600, hold_reason: null, ...payment },
  });

  it.each([
    ["after the fee was paid on another subscription", [summary("sub_old", "canceled", { charge_id: "ch_old", payment_intent_id: null, refund_state: "succeeded" }), summary("sub_hand", "trialing", null)]],
    ["after a Checkout that was never finished", [summary("sub_hand", "trialing", null)]],
  ])("a trial made by hand in Stripe %s is charged no setup fee", async (_name, summaries) => {
    const h = harness({
      checkoutSetupCents: 45_600,
      stripe: { subscriptions: { list: async () => [handMade], retrieve: async () => handMade }, invoices: { list: async () => [] } },
    });
    const result = await runBillingReconcile({
      store: { listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }], putState: async () => undefined, listSubscriptionSummaries: async () => summaries, deadStripeRows: async () => [], heartbeatOf: async () => new Date(NOW).toISOString() },
      event: h.deps,
      alert: h.deps.alert,
      now: () => NOW,
    });
    expect(h.fake.callsOf("invoiceItems.createForPrice")).toHaveLength(0);
    expect(h.fake.callsOf("invoiceItems.list")).toHaveLength(0);
    expect(result.failed).toBe(0);
    expect(h.alerts).toEqual([]);
  });
});

describe("invoice.payment_failed", () => {
  it("alerts payment_failed once the subscription is synced", async () => {
    const h = harness({
      stripe: {
        invoices: { retrieve: async () => invoice({ status: "open", billingReason: "subscription_cycle" }) },
        subscriptions: { retrieve: async () => sub({ status: "past_due" }) },
      },
    });
    await handleStripeInboxRow({ payload: payload({ event_type: "invoice.payment_failed", object_id: "in_2" }) }, h.deps);
    expect(h.writes.applySubscription?.[0]).toMatchObject({ status: "past_due" });
    expect(h.alerts.map((a) => a.kind)).toEqual(["payment_failed"]);
  });

  it("a stale event for an invoice that has since been paid raises nothing", async () => {
    const h = harness({
      stripe: {
        invoices: { retrieve: async () => invoice({ status: "paid", billingReason: "subscription_cycle" }) },
        subscriptions: { retrieve: async () => sub() },
      },
    });
    await handleStripeInboxRow({ payload: payload({ event_type: "invoice.payment_failed", object_id: "in_2" }) }, h.deps);
    expect(h.alerts).toHaveLength(0);
  });
});

describe("the sweep tells the owner of a failed renewal when the webhook was lost", () => {
  // Recorded long ago, so the alert repair step has nothing to do.
  const paid = { id: "pay_1", invoice_id: "in_1", currency: "usd", charge_id: null, payment_intent_id: null, created_at: "2026-10-01T00:00:00.000Z", setup_line_cents: null, refund_state: null, hold_reason: null };
  const summary = (status: string) => ({ id: "44444444-4444-4444-8444-444444444444", stripe_subscription_id: "sub_1", status, created_at: "2026-10-01T00:00:00.000Z", current_period_start: "2026-12-01T00:00:00.000Z", payment: paid });
  const open = (id: string) => invoice({ id, status: "open", billingReason: "subscription_cycle", amountPaidCents: 0, paidAt: null, payments: null });
  const told = (invoiceId: string, tenantId = TENANT_A) => ({ kind: "payment_failed", ids: { tenant_id: tenantId, invoice_id: invoiceId } });
  const reconcileStore = (over: Partial<ReconcileStore> = {}): ReconcileStore => ({
    listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }],
    putState: async () => undefined,
    listSubscriptionSummaries: async () => [summary("past_due")],
    deadStripeRows: async () => [],
    heartbeatOf: async () => new Date(NOW).toISOString(),
    ...over,
  });
  async function sweep(invoices: StripeInvoice[], status = "past_due") {
    const h = harness({ stripe: { subscriptions: { list: async () => [] }, invoices: { list: async () => invoices } } });
    await runBillingReconcile({ store: reconcileStore({ listSubscriptionSummaries: async () => [summary(status)] }), event: h.deps, alert: h.deps.alert, now: () => NOW });
    return h;
  }

  it("the sweep alone tells the owner, from that subscription's open invoice", async () => {
    const h = await sweep([open("in_2"), invoice({ id: "in_1" })]);
    expect(h.alerts).toEqual([told("in_2")]);
    expect(h.fake.callsOf("invoices.list").map((c) => c.args)).toEqual([[{ customerId: "cus_A", subscriptionId: "sub_1" }]]);
  });

  it("past_due with no open invoice raises nothing", async () => {
    expect((await sweep([invoice({ id: "in_1" })])).alerts).toEqual([]);
  });

  it("an active subscription costs no invoice list", async () => {
    const h = await sweep([open("in_2")], "active");
    expect(h.fake.callsOf("invoices.list")).toHaveLength(0);
    expect(h.alerts).toEqual([]);
  });

  it("an older invoice still open and already reported: the sweep names the newer failed renewal", async () => {
    const invoices = [open("in_3"), open("in_2")]; // newest first
    const h = harness({
      stripe: {
        invoices: { retrieve: async () => open("in_2"), list: async () => invoices },
        subscriptions: { retrieve: async () => sub({ status: "past_due" }), list: async () => [] },
      },
    });
    await handleStripeInboxRow({ payload: payload({ event_type: "invoice.payment_failed", object_id: "in_2" }) }, h.deps);
    await runBillingReconcile({ store: reconcileStore(), event: h.deps, alert: h.deps.alert, now: () => NOW });
    expect(h.alerts).toEqual([told("in_2"), told("in_3")]);
  });

  it("a failed invoice list counts against that business only", async () => {
    const h = harness({
      customers: { cus_A: TENANT_A, cus_B: TENANT_B },
      stripe: {
        subscriptions: { list: async () => [] },
        invoices: {
          list: async ({ customerId }: { customerId: string }) => {
            if (customerId === "cus_A") throw new StripeApiError("api_error", 500);
            return [open("in_2")];
          },
        },
      },
    });
    const states: Array<[string, string]> = [];
    const result = await runBillingReconcile({
      store: reconcileStore({
        listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }, { tenant_id: TENANT_B, stripe_customer_id: "cus_B" }],
        putState: async (scope, state) => void states.push([scope, state.lastResult]),
      }),
      event: h.deps,
      alert: h.deps.alert,
      now: () => NOW,
    });
    expect(h.alerts).toEqual([told("in_2", TENANT_B)]);
    expect(result.failed).toBe(1);
    expect(states).toEqual([[TENANT_A, "error"], [TENANT_B, "ok"], ["billing-reconcile-job", "partial"]]);
  });
});

describe("refund and dispute events", () => {
  const refundEvent = payload({
    event_type: "refund.updated",
    object_id: "re_1",
    charge_id: "ch_1",
    payment_intent_id: "pi_1",
    customer_id: null,
  });
  const refundStripe = (status: string, metadata: Record<string, string> = {}) => ({
    charges: { retrieve: async () => charge({ amountRefundedCents: 45_600 }) },
    refunds: {
      list: async () => [
        { id: "re_1", status, amountCents: 45_600, currency: "usd", chargeId: "ch_1", paymentIntentId: "pi_1", metadata, failureReason: null },
      ],
    },
  });

  it("records the refund with the charge's fresh refunded total and our row id from metadata", async () => {
    const rowId = "44444444-4444-4444-8444-444444444444";
    const h = harness({ stripe: refundStripe("succeeded", { refund_row_id: rowId }), refundResult: { applied: true, d4Id: "d4-1", d4State: "succeeded" } });
    await handleStripeInboxRow({ payload: refundEvent }, h.deps);
    expect(h.writes.recordRefundEvent?.[0]).toMatchObject({
      customerId: "cus_A",
      chargeId: "ch_1",
      refundId: "re_1",
      status: "succeeded",
      chargeRefundedCents: 45_600,
      rowId,
    });
    expect(h.alerts.map((a) => a.kind)).toEqual(["setup_fee_refunded"]);
  });

  it("ignores a metadata refund_row_id that is not a uuid", async () => {
    const h = harness({ stripe: refundStripe("pending", { refund_row_id: "not-a-uuid" }) });
    await handleStripeInboxRow({ payload: refundEvent }, h.deps);
    expect(h.writes.recordRefundEvent?.[0]).toMatchObject({ rowId: null });
  });

  it("a failed refund alerts refund_failed", async () => {
    const h = harness({ stripe: refundStripe("failed"), refundResult: { applied: true, d4Id: "d4-1", d4State: "failed" } });
    await handleStripeInboxRow({ payload: { ...refundEvent, event_type: "refund.failed" } }, h.deps);
    expect(h.alerts.map((a) => a.kind)).toEqual(["refund_failed"]);
  });

  it("a refund Stripe does not list yet is retried", async () => {
    const h = harness({
      stripe: { charges: { retrieve: async () => charge() }, refunds: { list: async () => [] } },
    });
    const error = await handleStripeInboxRow({ payload: refundEvent }, h.deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BillingPermanentError);
  });

  it("charge.refunded feeds every refund on the PaymentIntent through the same RPC", async () => {
    const h = harness({
      stripe: {
        charges: { retrieve: async () => charge({ amountRefundedCents: 3 }) },
        refunds: {
          list: async () => [
            { id: "re_1", status: "succeeded", amountCents: 1, currency: "usd", chargeId: "ch_1", paymentIntentId: "pi_1", metadata: {}, failureReason: null },
            { id: "re_2", status: "pending", amountCents: 2, currency: "usd", chargeId: "ch_1", paymentIntentId: "pi_1", metadata: {}, failureReason: null },
          ],
        },
      },
    });
    await handleStripeInboxRow(
      { payload: payload({ event_type: "charge.refunded", object_id: "ch_1", charge_id: "ch_1", payment_intent_id: "pi_1", customer_id: "cus_A" }) },
      h.deps,
    );
    expect(h.writes.recordRefundEvent).toHaveLength(2);
  });

  it("a dispute holds the row through the RPC and alerts", async () => {
    const h = harness({ stripe: { charges: { retrieve: async () => charge({ disputed: true }) } } });
    await handleStripeInboxRow(
      { payload: payload({ event_type: "charge.dispute.created", object_id: "dp_1", charge_id: "ch_1", customer_id: null }) },
      h.deps,
    );
    expect(h.writes.holdForDispute?.[0]).toEqual({ c: "cus_A", ch: "ch_1" });
    expect(h.alerts.map((a) => a.kind)).toEqual(["dispute_opened"]);
  });

  // Q141: a dispute has an answer deadline, so a person hears of every one, placed or not.
  const disputed = payload({ event_type: "charge.dispute.created", object_id: "dp_1", charge_id: "ch_1", customer_id: null });
  const disputeWorld = { charges: { retrieve: async () => charge({ disputed: true }) } };
  const noPaymentRow = { applied: false, held: false, reason: "unknown_payment" };

  it("a dispute with no payment row (a renewal, or before the first payment is saved) still alerts, under the same key", async () => {
    const early = harness({ stripe: disputeWorld, disputeResult: noPaymentRow });
    await handleStripeInboxRow({ payload: disputed }, early.deps);
    expect(early.alerts).toEqual([{ kind: "dispute_opened", ids: { tenant_id: TENANT_A, charge_id: "ch_1", dispute_id: "dp_1" } }]);
    // Handled again after the payment was saved (a retry): the row is marked, and it is the same message, not a second one.
    const late = harness({ stripe: disputeWorld });
    await handleStripeInboxRow({ payload: disputed }, late.deps);
    const key = (a: (typeof late.alerts)[number]) => notificationForAlert(a.kind, a.ids).dedupeKey;
    expect(key(late.alerts[0]!)).toBe(key(early.alerts[0]!));
  });

  it("a dispute on a charge we cannot place (no customer, or one not linked) alerts with no business and writes nothing", async () => {
    for (const customerId of ["cus_unlinked", null]) {
      const h = harness({ stripe: { charges: { retrieve: async () => charge({ disputed: true, customerId }) } } });
      expect(await handleStripeInboxRow({ payload: disputed }, h.deps)).toBeNull();
      expect(h.alerts).toEqual([{ kind: "dispute_opened", ids: { charge_id: "ch_1", dispute_id: "dp_1" } }]);
      expect(h.writes.holdForDispute).toBeUndefined();
      expect(notificationForAlert(h.alerts[0]!.kind, h.alerts[0]!.ids)).toMatchObject({ kind: "billing_attention", tenantId: null });
    }
  });
});

describe("customer.subscription.deleted", () => {
  const deleted = payload({ event_type: "customer.subscription.deleted", object_id: "sub_1" });
  const held = [{ id: "row1", stripe_subscription_id: "sub_1", status: "canceled" }];
  const item = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    customerId: "cus_A",
    amountCents: 500,
    currency: "usd",
    invoiceId: null,
    metadata: { period_id: PERIOD },
    ...over,
  });

  it("deletes our unattached overage item and moves the period to final_review", async () => {
    const deletedIds: string[] = [];
    const h = harness({
      held,
      periods: [{ id: PERIOD, overage_state: "billing" }],
      stripe: {
        subscriptions: { retrieve: async () => sub({ status: "canceled" }) },
        invoiceItems: {
          list: async () => [item("ii_1"), item("ii_other", { metadata: { period_id: "someone-else" } })],
          delete: async (id: string) => {
            deletedIds.push(id);
          },
        },
      },
    });
    await handleStripeInboxRow({ payload: deleted }, h.deps);
    expect(deletedIds).toEqual(["ii_1"]);
    expect(h.writes.overageToFinalReview).toEqual([{ id: PERIOD, from: "billing" }]);
  });

  it("leaves an item already attached to an invoice, and does not move its period", async () => {
    const h = harness({
      held,
      periods: [{ id: PERIOD, overage_state: "billing" }],
      stripe: {
        subscriptions: { retrieve: async () => sub({ status: "canceled" }) },
        invoiceItems: { list: async () => [item("ii_1", { invoiceId: "in_9" })] },
      },
    });
    await handleStripeInboxRow({ payload: deleted }, h.deps);
    expect(h.fake.callsOf("invoiceItems.delete")).toHaveLength(0);
    expect(h.writes.overageToFinalReview).toBeUndefined();
  });

  it("an approval-pending period with no item yet goes to final_review without a delete", async () => {
    const h = harness({
      held,
      periods: [{ id: PERIOD, overage_state: "awaiting_approval" }],
      stripe: {
        subscriptions: { retrieve: async () => sub({ status: "canceled" }) },
        invoiceItems: { list: async () => [] },
      },
    });
    await handleStripeInboxRow({ payload: deleted }, h.deps);
    expect(h.writes.overageToFinalReview).toEqual([{ id: PERIOD, from: "awaiting_approval" }]);
  });

  it("with no waiting period it deletes nothing (only the pending setup-item list is read)", async () => {
    const h = harness({ held, stripe: { subscriptions: { retrieve: async () => sub({ status: "canceled" }) }, invoiceItems: { list: async () => [] } } });
    await handleStripeInboxRow({ payload: deleted }, h.deps);
    expect(h.fake.callsOf("invoiceItems.delete")).toHaveLength(0);
    expect(h.writes.overageToFinalReview).toBeUndefined();
  });
});

describe("handleStripeInboxRow", () => {
  it("a payload that is not ours is permanent and touches nothing", async () => {
    const h = harness({});
    await expect(handleStripeInboxRow({ payload: { scrubbed: true } }, h.deps)).rejects.toBeInstanceOf(BillingPermanentError);
    expect(h.fake.calls).toHaveLength(0);
  });

  it("the strict fake fails loudly when a handler calls an operation the test did not expect", async () => {
    const h = harness({});
    await expect(handleStripeInboxRow({ payload: payload({}) }, h.deps)).rejects.toBeInstanceOf(StrictFakeError);
  });
});

describe("isHeartbeatStale", () => {
  const MIN = 60_000;
  it("is stale after more than twice the interval, and not before", () => {
    const last = new Date(NOW - 30 * MIN).toISOString();
    expect(isHeartbeatStale(last, 15, NOW)).toBe(false);
    expect(isHeartbeatStale(last, 14, NOW)).toBe(true);
  });
  it("a job that never ran is stale", () => {
    expect(isHeartbeatStale(null, 15, NOW)).toBe(true);
    expect(isHeartbeatStale("not a date", 15, NOW)).toBe(true);
  });
});

// An alert's dedupe key is built from its kind and ids (notificationForAlert), and a key is kept forever. So each key must
// name its episode: a second, separate occurrence must not be swallowed, and a repeat delivery must not be sent twice.
describe("alert keys name their episode", () => {
  const keyOf = (a: { kind: BillingAlertKind; ids: Record<string, string> }) => notificationForAlert(a.kind, a.ids).dedupeKey;
  const d4Row = { applied: true, d4Id: "44444444-4444-4444-8444-444444444444", d4State: "failed" };
  const refundWorld = (refundId: string) => ({
    charges: { retrieve: async () => charge({ amountRefundedCents: 0 }) },
    refunds: {
      list: async () => [
        { id: refundId, status: "failed", amountCents: 1, currency: "usd", chargeId: "ch_1", paymentIntentId: "pi_1", metadata: {}, failureReason: null },
      ],
    },
  });
  const refundFailed = (refundId: string) =>
    payload({ event_type: "refund.failed", object_id: refundId, charge_id: "ch_1", payment_intent_id: "pi_1", customer_id: null });

  it("a retried refund R2 that fails is a new alert, and a repeat delivery of R1 is the same key", async () => {
    const keys: string[] = [];
    for (const refundId of ["re_1", "re_1", "re_2"]) {
      const h = harness({ stripe: refundWorld(refundId), refundResult: d4Row });
      await handleStripeInboxRow({ payload: refundFailed(refundId) }, h.deps);
      keys.push(keyOf(h.alerts[0] as never));
    }
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("a second dispute on the same charge is a new alert; the same dispute twice is not", async () => {
    const keys: string[] = [];
    for (const disputeId of ["dp_1", "dp_1", "dp_2"]) {
      const h = harness({ stripe: { charges: { retrieve: async () => charge({ disputed: true }) } } });
      await handleStripeInboxRow(
        { payload: payload({ event_type: "charge.dispute.created", object_id: disputeId, charge_id: "ch_1", customer_id: null }) },
        h.deps,
      );
      keys.push(keyOf(h.alerts[0] as never));
    }
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("the same subscription lapsing twice (two spells of non-payment) is two alerts; a repeat delivery is one", async () => {
    const keys: string[] = [];
    for (const since of ["2026-12-01T00:00:00+00:00", "2026-12-01T00:00:00+00:00", "2027-01-01T00:00:00+00:00"]) {
      const h = harness({
        held: [{ id: "55555555-5555-4555-8555-555555555555", stripe_subscription_id: "sub_1", status: "unpaid", past_due_since: since }],
        stripe: { subscriptions: { retrieve: async () => sub({ status: "unpaid" }) } },
      });
      await handleStripeInboxRow({ payload: payload({}) }, h.deps);
      keys.push(keyOf(h.alerts[0] as never));
    }
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("a payment failure is keyed per invoice", async () => {
    const keys: string[] = [];
    for (const invoiceId of ["in_a", "in_a", "in_b"]) {
      const h = harness({
        stripe: {
          invoices: { retrieve: async () => invoice({ id: invoiceId, status: "open", billingReason: "subscription_cycle" }) },
          subscriptions: { retrieve: async () => sub({ status: "past_due" }) },
        },
      });
      await handleStripeInboxRow({ payload: payload({ event_type: "invoice.payment_failed", object_id: invoiceId }) }, h.deps);
      keys.push(keyOf(h.alerts.find((a) => a.kind === "payment_failed") as never));
    }
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  describe("reconcile alerts", () => {
    function reconcileStore(over: Partial<ReconcileStore>): ReconcileStore {
      return {
        listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }],
        putState: async () => undefined,
        listSubscriptionSummaries: async () => [],
        deadStripeRows: async () => [],
        heartbeatOf: async () => null,
        ...over,
      };
    }
    async function sweep(over: Partial<ReconcileStore>, nowMs: number) {
      const alerts: Array<{ kind: BillingAlertKind; ids: Record<string, string> }> = [];
      const alert = (kind: BillingAlertKind, ids: Record<string, string>) => {
        alerts.push({ kind, ids });
      };
      const fake = createStrictStripeFake({ subscriptions: { list: async () => [] } });
      await runBillingReconcile({
        store: reconcileStore(over),
        event: { stripe: fake.stripe, store: harness({}).deps.store, alert, now: () => nowMs },
        alert,
        now: () => nowMs,
      });
      return alerts;
    }

    it("the sweep also stays quiet about a canceled duplicate while another subscription is live, and says so for a canceled only one", async () => {
      const sweepSubs = async (held: Array<{ id: string; stripe_subscription_id: string; status: string }>) => {
        const alerts: Array<{ kind: BillingAlertKind }> = [];
        const alert = (kind: BillingAlertKind) => void (kind === "billing_lapsed" && alerts.push({ kind }));
        const fake = createStrictStripeFake({
          subscriptions: { list: async () => [sub({ id: "sub_dup", status: "canceled" })], retrieve: async () => sub({ id: "sub_dup", status: "canceled" }) },
        });
        await runBillingReconcile({
          store: reconcileStore({}),
          event: { stripe: fake.stripe, store: harness({ held }).deps.store, alert, now: () => NOW },
          alert,
          now: () => NOW,
        });
        return alerts;
      };
      expect(await sweepSubs([{ id: "r1", stripe_subscription_id: "sub_1", status: "active" }, { id: "r2", stripe_subscription_id: "sub_dup", status: "canceled" }])).toEqual([]);
      expect((await sweepSubs([{ id: "r2", stripe_subscription_id: "sub_dup", status: "canceled" }])).map((a) => a.kind)).toEqual(["billing_lapsed"]);
    });

    it("a permanent refusal for one subscription does not skip the customer's other subscriptions or later passes, and still counts as failed", async () => {
      const applied: string[] = [];
      let summariesRead = 0;
      const base = harness({}).deps.store;
      const store = {
        ...base,
        planCodeForPrices: async (ids: string[]) => (ids.includes("price_unknown") ? null : "test_plan"),
        applySubscription: async (a: { subscriptionId: string }) => {
          applied.push(a.subscriptionId);
          return { applied: true };
        },
      } as BillingEventStore;
      const subs: Record<string, StripeSubscription> = {
        sub_bad: sub({ id: "sub_bad", priceIds: ["price_unknown"] }),
        sub_ok: sub({ id: "sub_ok" }),
      };
      const fake = createStrictStripeFake({
        subscriptions: { list: async () => Object.values(subs), retrieve: async (id: string) => subs[id] as StripeSubscription },
      });
      const alert = () => undefined;
      const result = await runBillingReconcile({
        store: reconcileStore({
          listSubscriptionSummaries: async () => {
            summariesRead += 1;
            return [];
          },
        }),
        event: { stripe: fake.stripe, store, alert, now: () => NOW },
        alert,
        now: () => NOW,
      });
      expect(applied).toEqual(["sub_ok"]);
      expect(summariesRead).toBe(1);
      expect(result.failed).toBe(1);
    });

    describe("first payment search", () => {
      const summary = { id: "44444444-4444-4444-8444-444444444444", stripe_subscription_id: "sub_1", status: "active", created_at: "2026-12-01T00:00:00.000Z", payment: null };
      async function run(inv: StripeInvoice, ch: StripeCharge) {
        const h = harness({
          stripe: {
            subscriptions: { list: async () => [sub()], retrieve: async () => sub() },
            invoices: { list: async () => [inv], retrieve: async () => inv },
            charges: { retrieve: async () => ch },
          },
        });
        const states: Array<{ scope: string; state: { lastResult: string } }> = [];
        const result = await runBillingReconcile({
          store: reconcileStore({
            listSubscriptionSummaries: async () => [summary],
            putState: async (scope, state) => {
              states.push({ scope, state });
            },
          }),
          event: h.deps,
          alert: h.deps.alert,
          now: () => NOW,
        });
        return { h, result, states };
      }

      it("records a payment made days before a late apply, however old the invoice", async () => {
        const threeDaysBefore = Math.floor(NOW / 1000) - 3 * 86_400;
        const { h, result, states } = await run(invoice({ paidAt: threeDaysBefore }), charge());
        expect(result).toMatchObject({ firstPaymentsRecorded: 1, failed: 0 });
        expect(h.writes.recordFirstPayment).toHaveLength(1);
        expect(h.alerts.find((a) => a.kind === "first_payment_missing")).toBeUndefined();
        expect(states[0]?.state.lastResult).toBe("ok");
      });

      it("takes the oldest paid invoice above $0, not the newest subscription_create ($0 trial invoice)", async () => {
        const zero = invoice({ id: "in_0", amountPaidCents: 0, lines: [] });
        const day7 = invoice({ id: "in_7", billingReason: "subscription_cycle" });
        // Stripe lists newest first; the $0 trial invoice is the oldest and the day-7 invoice the newest.
        const h = harness({
          stripe: {
            subscriptions: { list: async () => [sub()], retrieve: async () => sub() },
            invoices: { list: async () => [day7, zero], retrieve: async (id: string) => (id === "in_7" ? day7 : zero) },
            charges: { retrieve: async () => charge() },
          },
        });
        const result = await runBillingReconcile({
          store: reconcileStore({ listSubscriptionSummaries: async () => [summary] }),
          event: h.deps,
          alert: h.deps.alert,
          now: () => NOW,
        });
        expect(result.firstPaymentsRecorded).toBe(1);
        expect(h.writes.recordFirstPayment).toHaveLength(1);
        expect(h.writes.recordFirstPayment?.[0]).toMatchObject({ invoiceId: "in_7", capturedCents: 57_900 });
      });

      it("only $0 invoices so far: nothing recorded", async () => {
        const zero = invoice({ id: "in_0", amountPaidCents: 0, lines: [] });
        const { h, result } = await run(zero, charge({ amountCapturedCents: 0 }));
        expect(result.firstPaymentsRecorded).toBe(0);
        expect(h.writes.recordFirstPayment).toBeUndefined();
      });

      it("a refusal for one subscription does not hide the customer's other subscription or the refund step", async () => {
        const mk = (n: number, status = "active", payment: null | { charge_id: string | null; payment_intent_id: string | null; refund_state: string | null } = null) => ({
          id: `4444444${n}-4444-4444-8444-444444444444`, stripe_subscription_id: `sub_${n}`, status, created_at: "2026-12-01T00:00:00.000Z",
          payment: payment && { id: `pay-${n}`, invoice_id: `in_${n}`, currency: "usd", created_at: new Date(NOW).toISOString(), setup_line_cents: 45_600, hold_reason: null, ...payment },
        });
        const invoices: Record<string, StripeInvoice> = {
          sub_1: invoice({ id: "in_1", subscriptionId: "sub_1", payments: [{ paymentIntentId: "pi_1", chargeId: "ch_1", status: "paid" }] }),
          sub_2: invoice({ id: "in_2", subscriptionId: "sub_2", payments: [{ paymentIntentId: "pi_2", chargeId: "ch_2", status: "paid" }] }),
        };
        const refundLists: string[] = [];
        const h = harness({
          stripe: {
            subscriptions: { list: async () => [], retrieve: async (id: string) => sub({ id }) },
            invoices: {
              list: async ({ subscriptionId }: { subscriptionId?: string }) => [invoices[subscriptionId as string] as StripeInvoice],
              retrieve: async (id: string) => Object.values(invoices).find((i) => i.id === id) as StripeInvoice,
            },
            // Subscription 1's charge belongs to someone else: a permanent refusal.
            charges: { retrieve: async (id: string) => charge({ id, paymentIntentId: id.replace("ch", "pi"), customerId: id === "ch_1" ? "cus_other" : "cus_A" }) },
            refunds: {
              list: async ({ paymentIntentId }: { paymentIntentId: string }) => {
                refundLists.push(paymentIntentId);
                return [];
              },
            },
          },
        });
        const result = await runBillingReconcile({
          store: reconcileStore({
            listSubscriptionSummaries: async () => [mk(1), mk(2), mk(3, "active", { charge_id: "ch_3", payment_intent_id: null, refund_state: "approved" })],
          }),
          event: h.deps,
          alert: h.deps.alert,
          now: () => NOW,
        });
        expect(h.writes.recordFirstPayment).toHaveLength(1);
        expect((h.writes.recordFirstPayment?.[0] as { invoiceId: string }).invoiceId).toBe("in_2");
        expect(refundLists).toEqual(["pi_3"]);
        expect(result).toMatchObject({ firstPaymentsRecorded: 1, failed: 1 });
      });

      it("mails the platform alerts this very run raised (billing_job_stale), and a mail that fails does not fail the sweep", async () => {
        const rows: PlatformAlertRow[] = [];
        const alert = (kind: BillingAlertKind, ids: Record<string, string>) => {
          const n = notificationForAlert(kind, ids);
          rows.push({ id: "00000000-0000-4000-8000-000000000001", kind: n.kind, tenantId: n.tenantId, dedupeKey: n.dedupeKey, createdAt: "2026-12-11T12:00:00+00:00" });
        };
        const delivered: string[] = [];
        const store: PlatformAlertStore = {
          listUndelivered: async () => rows.filter((r) => !delivered.includes(r.dedupeKey)),
          markDelivered: async (k) => void delivered.push(k),
        };
        const mails: string[] = [];
        const email: EmailProvider = {
          configured: () => true,
          send: async (m) => (mails.push(m.subject), { kind: "sent", providerMessageId: "re_1" }),
        };
        const fake = createStrictStripeFake({ subscriptions: { list: async () => [] } });
        const heartbeats: string[] = [];
        const sweepWith = (emailPlatformAlerts: () => Promise<PlatformEmailSummary>) =>
          runBillingReconcile({
            store: reconcileStore({
              heartbeatOf: async () => null,
              putState: async (scope, state) => void (scope === "billing-reconcile-job" && heartbeats.push(state.lastResult)),
            }),
            event: { stripe: fake.stripe, store: harness({}).deps.store, alert, now: () => NOW },
            alert,
            now: () => NOW,
            emailPlatformAlerts,
          });
        const result = await sweepWith(() => runPlatformAlertEmails({ store, email, to: "admin@synthetic.test" }));
        expect(result.staleJob).toBe(true);
        expect(mails).toEqual(["oiee billing alert: billing_job_stale"]);
        expect(result.platformEmail).toEqual({ sent: 1, failed: 0, configured: true });
        expect(delivered).toHaveLength(1);
        expect(heartbeats).toEqual(["ok"]);
        const broken = await sweepWith(async () => {
          throw new Error("mail down");
        });
        expect(broken.platformEmail).toEqual({ error: true });
        expect(broken.staleJob).toBe(true);
        // The mail failed, so the heartbeat says partial, not ok.
        expect(heartbeats).toEqual(["ok", "partial"]);
        await sweepWith(async () => ({ sent: 0, failed: 1, configured: false }));
        expect(heartbeats).toEqual(["ok", "partial", "partial"]);
      });

      it("a refused customer counts as failed: lastResult error, nothing recorded, the other businesses still run", async () => {
        const { h, result, states } = await run(invoice(), charge({ customerId: "cus_other" }));
        expect(result).toMatchObject({ firstPaymentsRecorded: 0, failed: 1 });
        expect(h.writes.recordFirstPayment).toBeUndefined();
        expect(states[0]).toEqual({ scope: TENANT_A, state: expect.objectContaining({ lastResult: "error" }) });
        expect(states.at(-1)?.scope).toBe("billing-reconcile-job");
      });
    });

    it("a stall in March is a new billing_job_stale alert, not the January one; the same stall twice is one key", async () => {
      const jan = "2026-01-10T00:00:00.000Z";
      const mar = "2026-03-10T00:00:00.000Z";
      const a1 = await sweep({ heartbeatOf: async () => jan }, Date.parse("2026-01-12T00:00:00.000Z"));
      const a2 = await sweep({ heartbeatOf: async () => jan }, Date.parse("2026-01-12T06:00:00.000Z"));
      const a3 = await sweep({ heartbeatOf: async () => mar }, Date.parse("2026-03-12T00:00:00.000Z"));
      const stale = (a: typeof a1) => keyOf(a.find((x) => x.kind === "billing_job_stale") as never);
      expect(stale(a1)).toBe(stale(a2));
      expect(stale(a3)).not.toBe(stale(a1));
    });

    it("a job that never ran is its own key", async () => {
      const never = await sweep({ heartbeatOf: async () => null }, NOW);
      const once = await sweep({ heartbeatOf: async () => "2026-01-10T00:00:00.000Z" }, NOW);
      const k = (a: typeof never) => keyOf(a.find((x) => x.kind === "billing_job_stale") as never);
      expect(k(never)).not.toBe(k(once));
    });

    it("an alert that fails to save is counted as failed and the next alert still runs (Q100)", async () => {
      const seen: BillingAlertKind[] = [];
      const alert = (kind: BillingAlertKind) => {
        seen.push(kind);
        if (kind === "stripe_inbox_dead") throw new Error("billing_alert_failed");
      };
      const fake = createStrictStripeFake({ subscriptions: { list: async () => [] } });
      const result = await runBillingReconcile({
        store: reconcileStore({ deadStripeRows: async () => [{ id: 7 }], heartbeatOf: async () => "2026-01-10T00:00:00.000Z" }),
        event: { stripe: fake.stripe, store: harness({}).deps.store, alert, now: () => NOW },
        alert,
        now: () => NOW,
      });
      expect(result.failed).toBe(1);
      expect(seen).toEqual(["stripe_inbox_dead", "billing_job_stale"]);
    });

    it("a dead inbox row that dies again on a later day is a new alert; the same day twice is one", async () => {
      const dead = async () => [{ id: 7 }];
      const d1 = await sweep({ deadStripeRows: dead, heartbeatOf: async () => new Date(NOW).toISOString() }, Date.parse("2026-12-11T01:00:00.000Z"));
      const d1b = await sweep({ deadStripeRows: dead, heartbeatOf: async () => new Date(NOW).toISOString() }, Date.parse("2026-12-11T20:00:00.000Z"));
      const d2 = await sweep({ deadStripeRows: dead, heartbeatOf: async () => new Date(NOW).toISOString() }, Date.parse("2026-12-12T01:00:00.000Z"));
      const k = (a: typeof d1) => keyOf(a.find((x) => x.kind === "stripe_inbox_dead") as never);
      expect(k(d1)).toBe(k(d1b));
      expect(k(d2)).not.toBe(k(d1));
    });
  });
});

describe("Q132 the sweep raises the alerts of a recorded first payment again", () => {
  type Own = { state: string; holdReason: string | null } | null;
  /** `own`: this payment's setup fee row. `other`: the business's row belongs to an earlier payment (or, null, there is none). */
  const run = async (own: Own, over: { line?: number | null; ageDays?: number; currency?: string; other?: Own } = {}) => {
    const row = own ? { id: "d4-1", paymentId: "pay-1", ...own } : over.other ? { id: "d4-0", paymentId: "pay-0", ...over.other } : null;
    const h = harness({ setupFee: row, stripe: { subscriptions: { list: async () => [], retrieve: async () => sub() } } });
    const summary = {
      id: "44444444-4444-4444-8444-444444444444", stripe_subscription_id: "sub_1", status: "active", created_at: "2026-12-01T00:00:00.000Z", current_period_start: null,
      payment: {
        id: "pay-1", invoice_id: "in_1", currency: over.currency ?? "usd", charge_id: null, payment_intent_id: null,
        created_at: new Date(NOW - (over.ageDays ?? 0) * 86_400_000 - 60_000).toISOString(),
        setup_line_cents: over.line === undefined ? 45_600 : over.line,
        refund_state: own?.state ?? null, hold_reason: own?.holdReason ?? null,
      },
    };
    const result = await runBillingReconcile({
      store: { listCustomers: async () => [{ tenant_id: TENANT_A, stripe_customer_id: "cus_A" }], putState: async () => undefined, listSubscriptionSummaries: async () => [summary], deadStripeRows: async () => [], heartbeatOf: async () => new Date(NOW).toISOString() },
      event: h.deps,
      alert: h.deps.alert,
      now: () => NOW,
    });
    expect(result).toMatchObject({ failed: 0, firstPaymentsRecorded: 0 });
    return h.alerts.map((a) => a.kind);
  };

  it.each([
    ["eligible", null, 45_600, ["new_business_paid"]],
    ["not_offered", null, null, ["new_business_paid"]],
    ["held", "setup_mismatch", 60_000, ["setup_fee_held", "new_business_paid"]],
    ["held", "setup_line_missing", null, ["setup_fee_held", "setup_line_missing"]],
    ["held", "setup_line_missing", 0, ["setup_fee_held", "setup_line_missing"]],
  ])("a %s row (%s), setup line %s", async (state, holdReason, line, kinds) => {
    expect(await run({ state, holdReason }, { line })).toEqual(kinds);
  });

  it.each(["proposed", "approved", "canceled", "succeeded"])("a %s row is a person's or the job's by now: the sweep stays quiet", async (state) => {
    expect(await run({ state, holdReason: null })).toEqual([]);
  });

  it.each([
    ["closed without refund, then checked again: held manual", { state: "held", holdReason: "manual" }, null],
    ["released with an amount, declined, then checked again: eligible", { state: "eligible", holdReason: null }, null],
    ["the same with a setup line of 0", { state: "eligible", holdReason: null }, 0],
  ])("a payment with no setup line raises no go-live alert after %s", async (_name, own, line) => {
    expect(await run(own, { line })).toEqual([]);
  });

  it("only payments recorded in the last 7 days are looked at", async () => {
    const own = { state: "eligible", holdReason: null };
    expect(await run(own, { ageDays: 6 })).toEqual(["new_business_paid"]);
    expect(await run(own, { ageDays: 7 })).toEqual([]);
  });

  it("a payment with no row because the currencies differed gets its currency alert again", async () => {
    expect(await run(null, { currency: "eur" })).toEqual(["currency_mismatch", "new_business_paid"]);
  });

  it("a returning business's payment does not take the hold of the earlier payment's row for its own", async () => {
    expect(await run(null, { line: null, other: { state: "held", holdReason: "setup_mismatch" } })).toEqual(["new_business_paid"]);
  });
});
