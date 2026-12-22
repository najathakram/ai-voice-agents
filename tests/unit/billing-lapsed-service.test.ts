import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createLapsedServiceStore, runLapsedServiceAlerts, type LapsedServiceStore } from "@/modules/billing/lapsed-service";
import { audienceFor, createRecordingNotifier } from "@/modules/billing/notifier";

// F2: a suspended or lapsed business that still takes calls or sends texts raises one staff alert a day. Nothing is
// stopped. Synthetic ids and rows; the database is a small in-memory fake that understands the filters the store uses.

const NOW = new Date("2026-12-20T12:00:00Z");
const GRACE_DAYS = 7;
const T = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

/** supabase-js's chain over in-memory rows: eq, in, gte, order, limit, and a head count. Anything else throws, so a new filter cannot slip by untested. */
function fakeClient(tables: Tables): SupabaseClient {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      let head = false;
      const q = {
        select: (_cols: string, opts?: { head?: boolean }) => ((head = Boolean(opts?.head)), q),
        eq: (col: string, v: unknown) => ((rows = rows.filter((r) => r[col] === v)), q),
        in: (col: string, vs: unknown[]) => ((rows = rows.filter((r) => vs.includes(r[col]))), q),
        gte: (col: string, v: string) => ((rows = rows.filter((r) => typeof r[col] === "string" && (r[col] as string) >= v)), q),
        order: () => q,
        limit: () => q,
        then: (ok: (v: unknown) => void) => ok(head ? { count: rows.length, error: null } : { data: rows, error: null }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

const sub = (tenant: number, status: string, over: Row = {}): Row => ({
  tenant_id: T(tenant), status, pause_collection: false, cancel_at_period_end: false, past_due_since: null, created_at: ago(60 * DAY), updated_at: ago(DAY), ...over,
});

describe("which businesses count as lapsed", () => {
  const tables: Tables = {
    tenants: [{ id: T(1), status: "suspended" }, { id: T(2), status: "active" }],
    billing_subscriptions: [
      sub(1, "active"), // suspended wins whatever its billing says
      sub(2, "canceled"), // canceled: lapsed
      sub(3, "unpaid"), // unpaid: lapsed
      sub(4, "past_due", { past_due_since: ago(8 * DAY) }), // grace over: lapsed
      sub(5, "past_due", { past_due_since: ago(2 * DAY) }), // still in grace: not lapsed
      sub(6, "active", { cancel_at_period_end: true }), // canceled but paid to the end of the month: not lapsed
      sub(7, "canceled", { created_at: ago(90 * DAY) }), // canceled long ago, then paid again with a newer live subscription
      sub(7, "active", { created_at: ago(10 * DAY) }),
    ],
  };
  it("is suspended, canceled, unpaid or past grace; never ending, in grace or paid again", async () => {
    const found = await createLapsedServiceStore(fakeClient(tables)).listLapsed(GRACE_DAYS, NOW);
    expect(found.businesses.map((b) => b.tenantId.slice(-1)).sort()).toEqual(["1", "2", "3", "4"]);
    expect(found.capped).toBe(false);
  });
  it("says so when a read hits its limit, so a missed business is never silent", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const many = Array.from({ length: 200 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, status: "suspended" }));
    const found = await createLapsedServiceStore(fakeClient({ tenants: many })).listLapsed(GRACE_DAYS, NOW);
    expect(found.capped).toBe(true);
    expect(found.businesses).toHaveLength(200);
    expect(spy).toHaveBeenCalledWith("lapsed_service_read_cap_hit");
    spy.mockRestore();
  });
  it("counts calls, caller texts and owner texts inside the window, for that business only", async () => {
    const store = createLapsedServiceStore(
      fakeClient({
        calls: [{ tenant_id: T(2), sort_at: ago(3_600_000) }, { tenant_id: T(2), sort_at: ago(3 * DAY) }, { tenant_id: T(3), sort_at: ago(60_000) }],
        caller_texts: [{ tenant_id: T(2), sent_at: ago(60_000) }, { tenant_id: T(2), sent_at: null }],
        notification_deliveries: [{ tenant_id: T(2), channel: "sms", sent_at: ago(60_000) }, { tenant_id: T(2), channel: "email", sent_at: ago(60_000) }],
      }),
    );
    expect(await store.activitySince(T(2), new Date(NOW.getTime() - DAY))).toEqual({ calls: 1, texts: 2 });
    expect(await store.activitySince(T(4), new Date(NOW.getTime() - DAY))).toEqual({ calls: 0, texts: 0 });
  });
});

describe("the alert", () => {
  const store = (lapsed: number[], active: Record<string, { calls: number; texts: number }>): LapsedServiceStore => ({
    listLapsed: async () => ({ businesses: lapsed.map((n) => ({ tenantId: T(n) })), capped: false }),
    activitySince: async (id) => active[id] ?? { calls: 0, texts: 0 },
  });

  it("is for the platform admin only", () => {
    expect(audienceFor("service_after_lapse")).toEqual(["platform_admin"]);
  });
  it("is raised for a lapsed or suspended business that took a call or sent a text, keyed per business per day", async () => {
    const notifier = createRecordingNotifier();
    const summary = await runLapsedServiceAlerts({
      store: store([1, 2, 3], { [T(1)]: { calls: 2, texts: 0 }, [T(2)]: { calls: 0, texts: 1 } }),
      notifier,
      graceDays: GRACE_DAYS,
      now: NOW,
    });
    expect(summary).toEqual({ lapsed: 3, active: 2, alerted: 2, capped: false });
    expect(notifier.sent).toEqual([
      { kind: "service_after_lapse", tenantId: T(1), subjectId: null, dedupeKey: `service_after_lapse:${T(1)}:2026-12-20` },
      { kind: "service_after_lapse", tenantId: T(2), subjectId: null, dedupeKey: `service_after_lapse:${T(2)}:2026-12-20` },
    ]);
  });
  it("uses the same key all day and a new one the next day", async () => {
    const s = store([2], { [T(2)]: { calls: 1, texts: 0 } });
    const keys = async (now: Date) => {
      const notifier = createRecordingNotifier();
      await runLapsedServiceAlerts({ store: s, notifier, graceDays: GRACE_DAYS, now });
      return notifier.sent.map((n) => n.dedupeKey);
    };
    const morning = await keys(new Date("2026-12-20T01:00:00Z"));
    expect(await keys(new Date("2026-12-20T23:00:00Z"))).toEqual(morning);
    expect(await keys(new Date("2026-12-21T01:00:00Z"))).not.toEqual(morning);
  });
  it("raises nothing when no business is lapsed", async () => {
    const notifier = createRecordingNotifier();
    expect(await runLapsedServiceAlerts({ store: store([], {}), notifier, graceDays: GRACE_DAYS, now: NOW })).toEqual({ lapsed: 0, active: 0, alerted: 0, capped: false });
    expect(notifier.sent).toEqual([]);
  });
  it("does not count an alert that failed to record", async () => {
    const notifier = createRecordingNotifier("not_stored");
    const summary = await runLapsedServiceAlerts({ store: store([2], { [T(2)]: { calls: 1, texts: 0 } }), notifier, graceDays: GRACE_DAYS, now: NOW });
    expect(summary).toEqual({ lapsed: 1, active: 1, alerted: 0, capped: false });
  });
});
