import { describe, expect, it } from "vitest";
import { createRecordingNotifier } from "@/modules/billing/notifier";
import { parsePlanRow } from "@/modules/billing/plan";
import {
  BOOK_MAX_ROUNDS,
  createUsageStore,
  runUsageAlerts,
  runUsageBooking,
  thresholdReached,
  type AlertPeriod,
  type BookResult,
  type UsageStore,
} from "@/modules/billing/usage";

// Test-only figures. The real ones live in the billing_plans row.
function plan(overrides: Record<string, unknown> = {}) {
  return parsePlanRow({
    code: "test_plan",
    currency: "usd",
    monthly_price_id: "price_monthly1",
    setup_price_id: "price_setup1",
    portal_configuration_id: null,
    monthly_cents: 12_300,
    setup_cents: 45_600,
    allowance_minutes: 1000,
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

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-12-20T12:00:00Z");
const book = (o: Partial<BookResult> = {}): BookResult => ({ scanned: 0, booked: 0, adjusted: 0, waiting: 0, hasMore: false, ...o });

function makeStore(opts: {
  tenants?: string[];
  book?: (tenant: string, call: number) => BookResult | Error;
  periods?: AlertPeriod[];
}) {
  const marks: Array<{ periodId: string; threshold: number }> = [];
  const bookCalls: Array<{ tenant: string; limit: number }> = [];
  const periods = opts.periods ?? [];
  const store: UsageStore = {
    listTenantsToBook: async () => opts.tenants ?? [],
    bookCalls: async (tenant, limit) => {
      bookCalls.push({ tenant, limit });
      const r = (opts.book ?? (() => book()))(tenant, bookCalls.filter((c) => c.tenant === tenant).length);
      if (r instanceof Error) throw r;
      return r;
    },
    listAlertCandidates: async () => periods.map((p) => ({ ...p, alertSent: { ...p.alertSent } })),
    markAlert: async (_t, periodId, threshold) => {
      const first = !marks.some((m) => m.periodId === periodId && m.threshold === threshold);
      if (first) {
        marks.push({ periodId, threshold });
        const p = periods.find((x) => x.periodId === periodId);
        if (p) p.alertSent[String(threshold)] = NOW.toISOString();
      }
      return first;
    },
  };
  return { store, marks, bookCalls };
}

const period = (usedSeconds: number, extra: Partial<AlertPeriod> = {}): AlertPeriod => ({
  tenantId: T1,
  periodId: P1,
  usedSeconds,
  allowanceMinutes: 1000,
  alertSent: {},
  ...extra,
});

// The booking rules (failed and null-duration calls are not booked, a change after close is an adjustment in the open
// period) are SQL and are proved in supabase/tests/database/050_billing.test.sql. These tests cover what TypeScript owns.
describe("usage booking (the driver of usage_book_calls)", () => {
  it("keeps going while the database says there is more, and stops at the round limit", async () => {
    const { store, bookCalls } = makeStore({ tenants: [T1], book: () => book({ scanned: 200, booked: 200, hasMore: true }) });
    const out = await runUsageBooking({ store });
    expect(bookCalls).toHaveLength(BOOK_MAX_ROUNDS);
    expect(out.booked).toBe(200 * BOOK_MAX_ROUNDS);
  });

  it("stops after one round when there is no more", async () => {
    const { store, bookCalls } = makeStore({ tenants: [T1], book: () => book({ scanned: 3, booked: 2, adjusted: 1, waiting: 1 }) });
    const out = await runUsageBooking({ store });
    expect(bookCalls).toHaveLength(1);
    expect(out).toEqual({ tenants: 1, booked: 2, adjusted: 1, waiting: 1, failed: 0 });
  });

  it("one business failing does not stop the next", async () => {
    const { store } = makeStore({
      tenants: [T1, T2],
      book: (t) => (t === T1 ? new Error("db down") : book({ booked: 4 })),
    });
    const out = await runUsageBooking({ store });
    expect(out.failed).toBe(1);
    expect(out.booked).toBe(4);
  });

  it("maps the database answer (snake_case) to the typed result", async () => {
    const client = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        expect(name).toBe("usage_book_calls");
        expect(args).toEqual({ p_tenant_id: T1, p_limit: 7 });
        return { data: { scanned: 5, booked: 3, adjusted: 1, waiting: 1, has_more: true }, error: null };
      },
    };
    const store = createUsageStore(client as never);
    expect(await store.bookCalls(T1, 7)).toEqual({ scanned: 5, booked: 3, adjusted: 1, waiting: 1, hasMore: true });
  });

  it("a database error is a thrown failure, never a quiet zero", async () => {
    const client = { rpc: async () => ({ data: null, error: { code: "XX000" } }) };
    await expect(createUsageStore(client as never).bookCalls(T1, 5)).rejects.toThrow();
  });
});

describe("threshold math", () => {
  it("is integer math: 800 of 1000 is 80 percent, 799 is not", () => {
    expect(thresholdReached(800, 1000, 80)).toBe(true);
    expect(thresholdReached(799, 1000, 80)).toBe(false);
    expect(thresholdReached(1000, 1000, 100)).toBe(true);
    expect(thresholdReached(999, 1000, 100)).toBe(false);
  });
  it("a plan with no allowance never alerts", () => {
    expect(thresholdReached(0, 0, 80)).toBe(false);
    expect(thresholdReached(500, 0, 100)).toBe(false);
  });
});

describe("usage alerts", () => {
  it("rounds the seconds up to a minute before comparing (47,941 s is 800 minutes, 47,940 s is 799)", async () => {
    const a = makeStore({ periods: [period(47_941)] });
    const rec = createRecordingNotifier();
    const out = await runUsageAlerts({ store: a.store, notifier: rec, plan: plan(), now: NOW });
    expect(out.sent).toBe(1);
    expect(rec.sent[0]?.kind).toBe("usage_80");
    const b = makeStore({ periods: [period(47_940)] });
    const rec2 = createRecordingNotifier();
    await runUsageAlerts({ store: b.store, notifier: rec2, plan: plan(), now: NOW });
    expect(rec2.sent).toHaveLength(0);
  });

  it("sends each threshold once per period: a second run sends nothing", async () => {
    const { store, marks } = makeStore({ periods: [period(48_000)] });
    const rec = createRecordingNotifier();
    await runUsageAlerts({ store, notifier: rec, plan: plan(), now: NOW });
    await runUsageAlerts({ store, notifier: rec, plan: plan(), now: NOW });
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0]).toMatchObject({ kind: "usage_80", tenantId: T1, subjectId: P1, dedupeKey: `usage_80:${P1}` });
    expect(marks).toEqual([{ periodId: P1, threshold: 80 }]);
  });

  it("80 then 100 are two alerts in the same period", async () => {
    const periods = [period(48_000)];
    const { store } = makeStore({ periods });
    const rec = createRecordingNotifier();
    await runUsageAlerts({ store, notifier: rec, plan: plan(), now: NOW });
    periods[0]!.usedSeconds = 60_000;
    await runUsageAlerts({ store, notifier: rec, plan: plan(), now: NOW });
    expect(rec.sent.map((n) => n.kind)).toEqual(["usage_80", "usage_100"]);
    expect(rec.sent[1]?.dedupeKey).toBe(`usage_100:${P1}`);
  });

  it("a jump past both thresholds sends one alert (the highest) and marks both", async () => {
    const { store, marks } = makeStore({ periods: [period(63_000)] });
    const rec = createRecordingNotifier();
    await runUsageAlerts({ store, notifier: rec, plan: plan(), now: NOW });
    expect(rec.sent.map((n) => n.kind)).toEqual(["usage_100"]);
    expect(marks.map((m) => m.threshold).sort((a, b) => a - b)).toEqual([80, 100]);
  });

  it("an alert that could not be handed over is not marked, so it goes out later", async () => {
    const { store, marks } = makeStore({ periods: [period(48_000)] });
    const down = createRecordingNotifier("not_connected");
    const first = await runUsageAlerts({ store, notifier: down, plan: plan(), now: NOW });
    expect(first).toEqual({ checked: 1, sent: 0, pending: 1 });
    expect(marks).toHaveLength(0);
    const up = createRecordingNotifier("sent");
    const second = await runUsageAlerts({ store, notifier: up, plan: plan(), now: NOW });
    expect(second.sent).toBe(1);
    expect(marks).toHaveLength(1);
  });

  it("thresholds come from the plan row, not from code", async () => {
    const { store } = makeStore({ periods: [period(30_000)] }); // 500 minutes = 50%
    const rec = createRecordingNotifier();
    await runUsageAlerts({ store, notifier: rec, plan: plan({ alert_thresholds: [50, 100] }), now: NOW });
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0]?.dedupeKey).toBe(`usage_50:${P1}`);
  });

  it("a period with no allowance sends nothing", async () => {
    const { store } = makeStore({ periods: [period(60_000, { allowanceMinutes: 0 })] });
    const rec = createRecordingNotifier();
    await runUsageAlerts({ store, notifier: rec, plan: plan(), now: NOW });
    expect(rec.sent).toHaveLength(0);
  });
});
