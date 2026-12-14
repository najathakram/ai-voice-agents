/**
 * S5-F3 integration: a usage threshold crossed in the last minutes of a billing period still alerts. The billing job runs every
 * 15 minutes and used to look only at periods that had not ended yet, so a crossing in the final stretch was never seen.
 * Real store and real SQL, LOCAL Supabase stack, test data only. Written for CI (not run on the laptop).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRecordingNotifier } from "@/modules/billing/notifier";
import { parsePlanRow } from "@/modules/billing/plan";
import { createUsageStore, runUsageAlerts, type UsageStore } from "@/modules/billing/usage";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const run = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const MINUTE = 60_000;
const tenants: SyntheticTenant[] = [];
const planCode = `tail_${run}`;
const FIGURES = { allowance_minutes: 100, overage_cents_per_minute: 25, settle_hours: 2 } as const;

beforeAll(async () => {
  const { error } = await db.from("billing_plans").insert({
    code: planCode, currency: "usd", monthly_cents: 29_900, setup_cents: 59_900, refund_window_hours: 336,
    overage_mode: "off", active: false, ...FIGURES,
  });
  expect(error).toBeNull();
});

afterAll(async () => {
  for (const t of tenants) await deleteTenant(db, t.tenantId);
});

const plan = () =>
  parsePlanRow({
    code: planCode, currency: "usd", monthly_price_id: null, setup_price_id: null, portal_configuration_id: null,
    monthly_cents: 29_900, setup_cents: 59_900, alert_thresholds: [80, 100], grace_days: 7, rounding: "period_ceil",
    min_real_call_seconds: 10, refund_window_hours: 336, refund_mode: "approve", auto_approve_after_hours: 72,
    overage_mode: "off", cancel_after_refund: false, second_setup_fee: false, excluded_dispositions: [], ...FIGURES,
  });

/** A business whose period ended `endedMinutesAgo` minutes ago (still open: it settles `settle_hours` after its end) with one booked call. */
async function periodEndedWith(label: string, endedMinutesAgo: number, seconds: number) {
  const tenant = await createTenant(db, label);
  tenants.push(tenant);
  const n = `${label}${run}${tenants.length}`;
  const end = new Date(Date.now() - endedMinutesAgo * MINUTE);
  const start = new Date(end.getTime() - 30 * DAY);
  for (const [fn, args] of [
    ["billing_link_customer", { p_tenant_id: tenant.tenantId, p_stripe_customer_id: `cus_${n}` }],
    [
      "billing_apply_subscription",
      {
        p_stripe_customer_id: `cus_${n}`, p_stripe_subscription_id: `sub_${n}`, p_plan_code: planCode, p_status: "active",
        p_pause_collection: false, p_cancel_at_period_end: false, p_current_period_start: start.toISOString(),
        p_current_period_end: end.toISOString(), p_canceled_at: null, p_stripe_updated_at: new Date(Date.now() - 20 * DAY).toISOString(),
      },
    ],
  ] as const) {
    const { error } = await db.rpc(fn, args);
    expect(error, fn).toBeNull();
  }
  // The crossing call finishes inside the last 20 minutes of the period.
  const startedAt = new Date(end.getTime() - 20 * MINUTE - seconds * 1000);
  const { error } = await db.from("calls").insert({
    tenant_id: tenant.tenantId, agent_id: tenant.agentId, provider_conversation_id: `tail-${randomUUID()}`, status: "completed",
    started_at: startedAt.toISOString(), ended_at: new Date(startedAt.getTime() + seconds * 1000).toISOString(), duration_seconds: seconds,
  });
  expect(error).toBeNull();
  const store = createUsageStore(db);
  await store.bookCalls(tenant.tenantId, 200);
  return { tenant, store };
}

/** The real store, but listing only this test's business (the shared test database keeps other tests' periods, L-008). */
function scoped(store: UsageStore, tenantId: string): UsageStore {
  return { ...store, listAlertCandidates: async (now) => (await store.listAlertCandidates(now)).filter((p) => p.tenantId === tenantId) };
}

describe("usage alerts at the end of a period", () => {
  it.each([
    { label: "tail80", seconds: 85 * 60, kind: "usage_80" },
    { label: "tail100", seconds: 105 * 60, kind: "usage_100" },
  ])("a $kind crossing in the last 20 minutes alerts once, even when the period has just ended", async ({ label, seconds, kind }) => {
    const { tenant, store } = await periodEndedWith(label, 5, seconds);
    const s = scoped(store, tenant.tenantId);
    const notifier = createRecordingNotifier();
    const first = await runUsageAlerts({ store: s, notifier, plan: plan(), now: new Date() });
    expect(notifier.sent.map((n) => n.kind)).toEqual([kind]);
    expect(first.sent).toBe(1);
    // Asked again (the next run, before the period closes): nothing more is sent.
    await runUsageAlerts({ store: s, notifier, plan: plan(), now: new Date() });
    expect(notifier.sent).toHaveLength(1);
  });

  it("a crossing already alerted before the period ended is not sent again at its end", async () => {
    const { tenant, store } = await periodEndedWith("tailseen", 5, 85 * 60);
    const { data: period } = await db.from("usage_periods").select("id").eq("tenant_id", tenant.tenantId).single();
    expect(await store.markAlert(tenant.tenantId, period!.id, 80)).toBe(true);
    const notifier = createRecordingNotifier();
    await runUsageAlerts({ store: scoped(store, tenant.tenantId), notifier, plan: plan(), now: new Date() });
    expect(notifier.sent).toHaveLength(0);
  });
});
