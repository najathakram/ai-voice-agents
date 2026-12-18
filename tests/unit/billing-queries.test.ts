import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { canSubscribeNow, isBillingConnected, loadBillingState } from "@/modules/billing/queries";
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

describe("loadBillingState (the /setup reader for non-owners)", () => {
  type PaymentRow = { amount_captured_cents: number; amount_refunded_cents: number };
  const kept: PaymentRow = { amount_captured_cents: 57_900, amount_refunded_cents: 0 };
  function fake(rows: unknown[], payments: PaymentRow[] = []) {
    const calls: Array<{ table: string; eq: [string, unknown][] }> = [];
    const client = {
      from(table: string) {
        const call = { table, eq: [] as [string, unknown][] };
        calls.push(call);
        const isPayments = table === "billing_payments";
        const q = { select: () => q, eq: (c: string, v: unknown) => (call.eq.push([c, v]), Promise.resolve({ data: isPayments ? payments : rows, count: isPayments ? payments.length : null, error: null })) };
        return q;
      },
    };
    return { calls, client: client as unknown as SupabaseClient };
  }

  it("reads only billing_subscriptions, scoped to the tenant, and derives the state and plan", async () => {
    const { calls, client } = fake([{ id: "s1", status: "active", created_at: "2026-12-01T00:00:00Z", pause_collection: false, cancel_at_period_end: false, current_period_end: null, past_due_since: null }], [kept]);
    const out = await loadBillingState("tenant-1", { client, plan: plan("price_m") });
    expect(calls).toEqual([
      { table: "billing_subscriptions", eq: [["tenant_id", "tenant-1"]] },
      { table: "billing_payments", eq: [["tenant_id", "tenant-1"]] },
    ]);
    expect(out.state).toBe("active");
    expect(out.plan).toMatchObject({ setupCents: 45_600, monthlyCents: 12_300, allowanceMinutes: 100, trialDays: 0 });
  });

  const sub = (status: string) => ({ id: "s1", status, created_at: "2026-12-01T00:00:00Z", pause_collection: false, cancel_at_period_end: false, current_period_end: null, past_due_since: null });

  it("a trialing subscription is the trial state and reads no payment rows", async () => {
    const { calls, client } = fake([sub("trialing")]);
    const out = await loadBillingState("t", { client, plan: plan("price_m") });
    expect(out).toMatchObject({ state: "trial", firstPaymentRecorded: false });
    expect(calls.map((c) => c.table)).toEqual(["billing_subscriptions"]);
  });

  it("past_due is told apart by whether a first payment was recorded (existence only, scoped to the tenant)", async () => {
    const none = fake([sub("past_due")], []);
    expect((await loadBillingState("t-1", { client: none.client, plan: plan(null) })).firstPaymentRecorded).toBe(false);
    const paid = fake([sub("past_due")], [kept]);
    expect((await loadBillingState("t-1", { client: paid.client, plan: plan(null) })).firstPaymentRecorded).toBe(true);
    expect(paid.calls[1]).toEqual({ table: "billing_payments", eq: [["tenant_id", "t-1"]] });
  });

  it("[Q99] active or ending with no paid payment row (a trial just ended) is not a recorded first payment", async () => {
    const run = (row: unknown, payments: PaymentRow[]) => loadBillingState("t", { client: fake([row], payments).client, plan: plan(null) });
    expect(await run(sub("active"), [])).toMatchObject({ state: "active", firstPaymentRecorded: false });
    expect(await run({ ...sub("active"), cancel_at_period_end: true }, [])).toMatchObject({ state: "ending", firstPaymentRecorded: false });
    expect((await run(sub("active"), [kept])).firstPaymentRecorded).toBe(true);
    expect((await run(sub("active"), [{ amount_captured_cents: 57_900, amount_refunded_cents: 57_900 }])).firstPaymentRecorded).toBe(false);
  });

  it("[Q98] a first payment refunded in full counts as never paid; a partial refund still counts", async () => {
    const full = fake([sub("past_due")], [{ amount_captured_cents: 57_900, amount_refunded_cents: 57_900 }]);
    expect((await loadBillingState("t-1", { client: full.client, plan: plan(null) })).firstPaymentRecorded).toBe(false);
    const part = fake([sub("past_due")], [{ amount_captured_cents: 57_900, amount_refunded_cents: 45_600 }]);
    expect((await loadBillingState("t-1", { client: part.client, plan: plan(null) })).firstPaymentRecorded).toBe(true);
  });

  it("no rows is none, and a read error throws", async () => {
    expect((await loadBillingState("t", { client: fake([]).client, plan: plan(null) })).state).toBe("none");
    const failing = { from: () => ({ select: () => ({ eq: () => Promise.resolve({ data: null, error: { message: "x" } }) }) }) } as unknown as SupabaseClient;
    await expect(loadBillingState("t", { client: failing, plan: plan(null) })).rejects.toThrow("billing read failed");
  });
});
