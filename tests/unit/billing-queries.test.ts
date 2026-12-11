import { describe, expect, it } from "vitest";
import { canSubscribeNow, isBillingConnected } from "@/modules/billing/queries";
import { parsePlanRow } from "@/modules/billing/plan";

const plan = (monthlyPriceId: string | null) =>
  parsePlanRow({
    code: "test_plan", currency: "usd", monthly_price_id: monthlyPriceId, setup_price_id: null, portal_configuration_id: null,
    monthly_cents: 12_300, setup_cents: 45_600, allowance_minutes: 100, overage_cents_per_minute: 10, alert_thresholds: [80, 100],
    grace_days: 7, rounding: "period_ceil", min_real_call_seconds: 10, refund_window_hours: 336, settle_hours: 2,
    refund_mode: "approve", auto_approve_after_hours: 72, overage_mode: "off", cancel_after_refund: false,
    second_setup_fee: false, excluded_dispositions: [],
  });

describe("who can subscribe (m6)", () => {
  it("a business with no plan can", () => {
    expect(canSubscribeNow("none", null)).toBe(true);
  });
  it("a business whose only plan was canceled or expired can start a new one", () => {
    expect(canSubscribeNow("lapsed", "canceled")).toBe(true);
    expect(canSubscribeNow("none", "incomplete_expired")).toBe(true);
  });
  it("a business with a plan that still exists cannot (checkout would refuse)", () => {
    for (const [state, status] of [
      ["active", "active"],
      ["ending", "active"],
      ["grace", "past_due"],
      ["lapsed", "unpaid"],
      ["incomplete", "incomplete"],
      ["collection_paused", "paused"],
    ] as const) {
      expect(canSubscribeNow(state, status), `${state}/${status}`).toBe(false);
    }
  });
});

describe("billing is connected only for a key the adapter accepts (m8)", () => {
  const p = plan("price_monthly1");
  it("a test key outside production, with a Price: connected", () => {
    expect(isBillingConnected(p, { STRIPE_SECRET_KEY: "sk_test_abc", APP_ENV: "staging" })).toBe(true);
    expect(isBillingConnected(p, { STRIPE_SECRET_KEY: "rk_test_abc", APP_ENV: "local" })).toBe(true);
  });
  it("a live key outside production is refused by the adapter, so the page says not connected", () => {
    expect(isBillingConnected(p, { STRIPE_SECRET_KEY: "sk_live_abc", APP_ENV: "staging" })).toBe(false);
    expect(isBillingConnected(p, { STRIPE_SECRET_KEY: "rk_live_abc", APP_ENV: "local" })).toBe(false);
  });
  it("a live key in production is accepted", () => {
    expect(isBillingConnected(p, { STRIPE_SECRET_KEY: "sk_live_abc", APP_ENV: "production" })).toBe(true);
  });
  it("no key, a key of an unknown shape, or no Price: not connected", () => {
    expect(isBillingConnected(p, { APP_ENV: "local" })).toBe(false);
    expect(isBillingConnected(p, { STRIPE_SECRET_KEY: "whatever", APP_ENV: "local" })).toBe(false);
    expect(isBillingConnected(plan(null), { STRIPE_SECRET_KEY: "sk_test_abc", APP_ENV: "local" })).toBe(false);
  });
});
