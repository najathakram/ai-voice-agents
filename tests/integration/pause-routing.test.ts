/**
 * S6 B3: pause and routing, through the real server actions, the real routing tick and the real database. Only the
 * provider is replaced (tests/support/fake-routing.ts); the cookie jar and the cache refresh are stubbed as in the
 * other S6 integration tests. Synthetic tenants; only this file's own rows are asserted on (L-008).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { createFakeRouting } from "../support/fake-routing";

const h = vi.hoisted(() => ({
  client: null as unknown,
  jar: new Map<string, { value: string; options: Record<string, unknown> }>(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)!.value } : undefined),
    getAll: () => [...h.jar.entries()].map(([name, c]) => ({ name, value: c.value })),
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      h.jar.set(name, { value, options });
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));

const { cancelScheduledPause, pauseNow, reopenPause, resumeNow, schedulePause } = await import("@/modules/pause/actions");
const { loadHistory, loadPauseView, loadScheduledPauses } = await import("@/modules/pause/queries");
const { runRoutingTick } = await import("@/modules/pause/routing-job");
const { notConnectedRouting } = await import("@/integrations/voice-routing/not-connected");
const { addDays } = await import("@/modules/pause/schedule");
const { localDate } = await import("@/modules/pause/present");

const db = serviceClient();
type Member = { client: SupabaseClient; userId: string };
let T = ""; // the business the current caller's page is for
let a: SyntheticTenant;
let b: SyntheticTenant;
let owner: Member;
let manager: Member;
let staff: Member;
let outsider: Member; // owner of B only
const userIds: string[] = [];
const VM = "+15550100141";
const VM2 = "+15550100142";

const as = (m: Member) => {
  h.client = m.client;
  h.jar.clear();
  T = m === outsider ? b.tenantId : a.tenantId;
};
const today = () => localDate(new Date().toISOString(), "America/New_York");
const openRows = async (tenantId: string) =>
  (await db.from("receptionist_pauses").select("id, kind, ended_at, cancelled_at").eq("tenant_id", tenantId).is("ended_at", null).is("cancelled_at", null)).data ?? [];
const routingRow = async (tenantId: string) => (await db.from("receptionist_routing").select("*").eq("tenant_id", tenantId).maybeSingle()).data;
const audit = async (tenantId: string, action: string) =>
  (await db.from("audit_log").select("action, actor_kind, actor_user_id, metadata").eq("tenant_id", tenantId).eq("action", action)).data ?? [];

beforeAll(async () => {
  a = await createTenant(db, "pause-a");
  b = await createTenant(db, "pause-b");
  const mk = async (t: SyntheticTenant, role: "owner" | "manager" | "staff"): Promise<Member> => {
    const m = await createMemberSession(db, t.tenantId, role);
    userIds.push(m.userId);
    return m;
  };
  owner = await mk(a, "owner");
  manager = await mk(a, "manager");
  staff = await mk(a, "staff");
  outsider = await mk(b, "owner");
});

afterAll(async () => {
  // Tenants with audit rows cannot be deleted (append-only audit_log); the unique names keep reruns apart.
  for (const t of [a, b]) await deleteTenant(db, t.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("pause through the actions", () => {
  it("pausing needs a voicemail number, and writes nothing without one", async () => {
    as(owner);
    expect(await pauseNow(T)).toEqual({ ok: false, code: "needs_voicemail_number" });
    expect(await schedulePause({ tenantId: T, firstDay: addDays(today(), 3), lastDay: addDays(today(), 4) })).toEqual({ ok: false, code: "needs_voicemail_number" });
    expect(await openRows(a.tenantId)).toHaveLength(0);
    await db.from("tenants").update({ voicemail_number: VM }).eq("id", a.tenantId);
    await db.from("tenants").update({ voicemail_number: VM }).eq("id", b.tenantId);
  });

  it("staff cannot pause; a manager can; the second pause is not a second row", async () => {
    as(staff);
    expect(await pauseNow(T)).toEqual({ ok: false, code: "forbidden" });
    expect(await resumeNow(T)).toEqual({ ok: false, code: "forbidden" });
    expect(await openRows(a.tenantId)).toHaveLength(0);

    as(manager);
    const first = await pauseNow(T);
    expect(first).toMatchObject({ ok: true, already: false });
    const second = await pauseNow(T);
    expect(second).toMatchObject({ ok: true, already: true });
    expect(await openRows(a.tenantId)).toHaveLength(1);
    expect(await audit(a.tenantId, "pause.started")).toHaveLength(1);
  });

  it("[X] the business is the one in the session: owner B pausing leaves A alone and the reverse", async () => {
    as(outsider);
    expect(await pauseNow(T)).toMatchObject({ ok: true });
    expect(await openRows(b.tenantId)).toHaveLength(1);
    expect(await openRows(a.tenantId)).toHaveLength(1);
    expect(await resumeNow(T)).toMatchObject({ ok: true });
    expect(await openRows(b.tenantId)).toHaveLength(0);
    expect(await openRows(a.tenantId)).toHaveLength(1);
    // Straight through the database, naming the other business: refused.
    const r = await outsider.client.rpc("pause_now", { p_tenant_id: a.tenantId });
    expect(r.data).toEqual({ error: "not_found" });
    const st = await outsider.client.rpc("receptionist_pause_state", { p_tenant_id: a.tenantId });
    expect(st.data).toEqual({ error: "not_found" });
  });

  it("resume answers the ids it ended, and Undo puts them back within 60 seconds", async () => {
    as(owner);
    const r = await resumeNow(T);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ids).toHaveLength(1);
    expect(await openRows(a.tenantId)).toHaveLength(0);
    const back = await reopenPause(T, r.ids);
    expect(back).toMatchObject({ ok: true });
    expect(await openRows(a.tenantId)).toHaveLength(1);
    expect(await audit(a.tenantId, "pause.reopened")).toHaveLength(1);
    expect(await resumeNow(T)).toMatchObject({ ok: true });
  });

  it("Undo of a pause ends only the pause it made, never a scheduled pause that is running", async () => {
    as(owner);
    const made = await pauseNow(T);
    expect(made).toMatchObject({ ok: true, already: false });
    if (!made.ok) return;
    const running = await schedulePause({ tenantId: T, firstDay: today(), lastDay: today() });
    expect(running).toMatchObject({ ok: true });
    const undone = await resumeNow(T, [made.id]);
    expect(undone).toEqual({ ok: true, ids: [made.id] });
    const left = await openRows(a.tenantId);
    expect(left.map((x) => x.kind)).toEqual(["scheduled"]);
    // Resume with no list ends what is running now, and leaves the room clean.
    expect(await resumeNow(T)).toMatchObject({ ok: true });
    expect(await openRows(a.tenantId)).toHaveLength(0);
  });

  it("schedule, list, cancel; a pause that has started cannot be cancelled", async () => {
    as(owner);
    const later = await schedulePause({ tenantId: T, firstDay: addDays(today(), 10), lastDay: addDays(today(), 12) });
    expect(later).toMatchObject({ ok: true });
    const overlap = await schedulePause({ tenantId: T, firstDay: addDays(today(), 12), lastDay: addDays(today(), 14) });
    expect(overlap).toEqual({ ok: false, code: "overlaps" });
    const listed = await loadScheduledPauses(a.tenantId);
    expect(listed.map((p) => p.firstDay)).toEqual([addDays(today(), 10)]);
    expect(listed[0]!.timezone).toBe("America/New_York");
    if (!later.ok) return;
    expect(await cancelScheduledPause(T, later.id)).toEqual({ ok: true });
    expect(await cancelScheduledPause(T, later.id)).toEqual({ ok: false, code: "forbidden" });
    expect(await loadScheduledPauses(a.tenantId)).toHaveLength(0);

    const running = await schedulePause({ tenantId: T, firstDay: today(), lastDay: today() });
    expect(running).toMatchObject({ ok: true });
    if (running.ok) expect(await cancelScheduledPause(T, running.id)).toEqual({ ok: false, code: "in_progress" });
    // Resume ends the running one (and leaves nothing paused).
    const ended = await resumeNow(T);
    expect(ended.ok && ended.ids.length).toBe(1);
  });

  it("the history lists the last changes with who and when, for owners and managers only", async () => {
    as(owner);
    const history = await loadHistory(a.tenantId);
    expect(history.length).toBeGreaterThan(3);
    expect(history.some((h2) => h2.action === "pause.started" && h2.actorEmail !== null)).toBe(true);
    expect(history.every((h2) => h2.action.startsWith("pause."))).toBe(true);
    as(staff);
    expect(await loadHistory(a.tenantId)).toEqual([]);
  });

  it("many people pausing, resuming and scheduling at once never leave two open manual pauses (L-017)", async () => {
    const manualRows = async () =>
      ((await db.from("receptionist_pauses").select("id, started_at, ended_at").eq("tenant_id", a.tenantId).eq("kind", "manual").order("started_at").order("ended_at", { ascending: true, nullsFirst: false })).data ?? []) as { id: string; started_at: string; ended_at: string | null }[];
    const before = new Set((await manualRows()).map((r) => r.id));
    for (let round = 0; round < 10; round += 1) {
      const rpc = (m: Member, fn: string, args: Record<string, unknown>) => m.client.rpc(fn, { p_tenant_id: a.tenantId, ...args });
      const day = addDays(today(), 30 + round * 3);
      const results = await Promise.all([
        rpc(owner, "pause_now", {}),
        rpc(manager, "pause_now", {}),
        rpc(owner, "pause_resume", {}),
        rpc(manager, "pause_schedule", { p_first_day: day, p_last_day: day }),
        rpc(owner, "pause_schedule", { p_first_day: day, p_last_day: day }),
      ]);
      for (const r of results) expect(r.error).toBeNull();
      const manual = (await openRows(a.tenantId)).filter((x) => x.kind === "manual");
      expect(manual.length).toBeLessThanOrEqual(1);
      const same = (await openRows(a.tenantId)).filter((x) => x.kind === "scheduled");
      expect(same.length).toBeGreaterThanOrEqual(1);
      await rpc(owner, "pause_resume", {});
    }
    // The manual pauses these rounds made run one after another: each ends no earlier than it starts and starts no earlier
    // than the one before it ended (L-056).
    const made = (await manualRows()).filter((r) => !before.has(r.id));
    expect(made.length).toBeGreaterThan(0);
    made.forEach((r, i) => {
      if (r.ended_at !== null) expect(Date.parse(r.ended_at)).toBeGreaterThanOrEqual(Date.parse(r.started_at));
      const prev = made[i - 1];
      if (prev) expect(prev.ended_at === null ? Number.POSITIVE_INFINITY : Date.parse(prev.ended_at)).toBeLessThanOrEqual(Date.parse(r.started_at));
    });
    // Every scheduled day was taken once, never twice.
    const days = (await db.from("receptionist_pauses").select("first_day").eq("tenant_id", a.tenantId).eq("kind", "scheduled").is("cancelled_at", null).is("ended_at", null)).data ?? [];
    const seen = days.map((d) => d.first_day as string);
    expect(new Set(seen).size).toBe(seen.length);
    // Leave A clean for the routing tests: cancel what is left that has not started.
    for (const row of (await openRows(a.tenantId)).filter((x) => x.kind === "scheduled")) {
      as(owner);
      await cancelScheduledPause(T, row.id as string);
    }
  });
});

describe("the routing tick against the database", () => {
  it("the routing row is written only by the service function", async () => {
    const attempt = await owner.client.from("receptionist_routing").update({ adapter_status: "observed" }).eq("tenant_id", a.tenantId);
    expect(attempt.error?.code).toBe("42501");
    const insert = await owner.client.from("receptionist_routing").insert({ tenant_id: a.tenantId, adapter_status: "observed" });
    expect(insert.error?.code).toBe("42501");
    const viaRpc = await owner.client.rpc("routing_observed_record_service", {
      p_tenant_id: a.tenantId, p_adapter_status: "observed", p_observed_paused: true, p_observed_forward_to: VM,
      p_in_sync: true, p_applied: false, p_error_code: null, p_audit_action: null, p_desired_paused: true,
    });
    expect(viaRpc.error?.code).toBe("42501");
    expect(await routingRow(a.tenantId)).toBeNull();
  });

  it("with no provider lever the tick records 'not connected' and the screens say not active yet", async () => {
    as(owner);
    expect(await pauseNow(T)).toMatchObject({ ok: true });
    const r = await runRoutingTick(db, notConnectedRouting, { tenantId: a.tenantId });
    expect(r).toMatchObject({ checked: 1, notConnected: 1, applied: 0 });
    expect((await routingRow(a.tenantId))?.adapter_status).toBe("not_connected");
    const loaded = await loadPauseView(a.tenantId);
    expect(loaded?.view.key).toBe("not_active");
    expect(loaded?.view.title).toBe("Pause saved, not active yet");
    expect(JSON.stringify(loaded?.view)).not.toMatch(/calls go to your voicemail/i);
    await resumeNow(T);
  });

  it("applies a pause once, shows it only when read back, and leaves it alone on the next tick", async () => {
    const provider = createFakeRouting();
    as(owner);
    expect(await pauseNow(T)).toMatchObject({ ok: true });
    const first = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(first).toMatchObject({ applied: 1, reapplied: 0 });
    expect(provider.state.get(a.tenantId)).toEqual({ paused: true, forwardTo: VM });
    const row = await routingRow(a.tenantId);
    expect(row).toMatchObject({ adapter_status: "observed", observed_paused: true, observed_forward_to: VM, attempts: 0, mismatch_since: null });
    expect(await audit(a.tenantId, "routing.applied")).toHaveLength(1);
    expect((await audit(a.tenantId, "routing.applied"))[0]).toMatchObject({ actor_kind: "service", actor_user_id: null, metadata: { paused: true } });

    // Staff see the same words as the owner, with the number.
    as(staff);
    const staffView = await loadPauseView(a.tenantId);
    expect(staffView?.view.key).toBe("paused");
    expect(`${staffView?.view.title} ${staffView?.view.detail}`).toContain("Calls go to your voicemail at (555) 010-0141");

    const second = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(second).toMatchObject({ unchanged: 1, applied: 0 });
    expect(provider.applies).toHaveLength(1);
  });

  it("a provider reset during a pause is corrected on the next tick (audit routing.reapplied)", async () => {
    const provider = createFakeRouting();
    provider.setExternally(a.tenantId, { paused: true, forwardTo: VM });
    await runRoutingTick(db, provider, { tenantId: a.tenantId }); // matches: records it
    provider.setExternally(a.tenantId, { paused: false, forwardTo: null }); // an agent publish resets the rollout
    const before = (await audit(a.tenantId, "routing.reapplied")).length;
    const r = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(r).toMatchObject({ reapplied: 1 });
    expect(provider.state.get(a.tenantId)).toEqual({ paused: true, forwardTo: VM });
    expect(await audit(a.tenantId, "routing.reapplied")).toHaveLength(before + 1);
  });

  it("a voicemail change while paused re-applies the new number", async () => {
    const provider = createFakeRouting();
    provider.setExternally(a.tenantId, { paused: true, forwardTo: VM });
    await db.from("tenants").update({ voicemail_number: VM2 }).eq("id", a.tenantId);
    const r = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(r).toMatchObject({ applied: 1 });
    expect(provider.state.get(a.tenantId)).toEqual({ paused: true, forwardTo: VM2 });
    expect((await routingRow(a.tenantId))?.observed_forward_to).toBe(VM2);
  });

  it("an unreadable or rejecting provider is recorded as it is; the screen says could not pause after 5 minutes", async () => {
    const provider = createFakeRouting();
    provider.setExternally(a.tenantId, { paused: false, forwardTo: null });
    provider.failApplies("rejected");
    const r = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(r.failed).toBe(1);
    const row = await routingRow(a.tenantId);
    expect(row).toMatchObject({ adapter_status: "observed", observed_paused: false, attempts: 1, last_error_code: "provider_rejected" });
    expect(row?.mismatch_since).not.toBeNull();

    as(owner);
    const now = await loadPauseView(a.tenantId);
    expect(now?.view.key).toBe("pausing");
    const later = await loadPauseView(a.tenantId, new Date(Date.now() + 6 * 60_000));
    expect(later?.view.key).toBe("could_not");
    expect(later?.view.tryAgain).toBe(true);

    provider.failReads("unknown");
    const unreadable = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(unreadable.failed).toBe(1);
    expect((await routingRow(a.tenantId))?.adapter_status).toBe("unknown");

    // The next healthy tick sets it right and clears the problem.
    const healed = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(healed.applied + healed.reapplied).toBe(1);
    const row2 = await routingRow(a.tenantId);
    expect(row2).toMatchObject({ attempts: 0, mismatch_since: null, last_error_code: null });
  });

  it("resume is applied the same way, and a reading that has gone stale is not trusted", async () => {
    const provider = createFakeRouting();
    provider.setExternally(a.tenantId, { paused: true, forwardTo: VM2 });
    as(owner);
    expect(await resumeNow(T)).toMatchObject({ ok: true });
    const r = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(r).toMatchObject({ applied: 1 });
    expect(provider.state.get(a.tenantId)).toEqual({ paused: false, forwardTo: null });

    expect(await pauseNow(T)).toMatchObject({ ok: true });
    await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect((await loadPauseView(a.tenantId))?.view.key).toBe("paused");
    // Nothing has read the provider for 20 minutes: the screen no longer says calls go to voicemail.
    const stale = await loadPauseView(a.tenantId, new Date(Date.now() + 20 * 60_000));
    expect(stale?.view.key).toBe("could_not");
    expect(`${stale?.view.title} ${stale?.view.detail}`).not.toMatch(/calls go to your voicemail/i);
    await resumeNow(T);
  });

  it("a second tick on a business that is claimed leaves it alone until the turn is recorded or expires", async () => {
    const provider = createFakeRouting();
    provider.setExternally(a.tenantId, { paused: false, forwardTo: null });
    const first = await db.rpc("routing_claim_service", { p_tenant_id: a.tenantId, p_lease_seconds: 30 });
    expect(first.data).toBe(true);
    const second = await db.rpc("routing_claim_service", { p_tenant_id: a.tenantId, p_lease_seconds: 30 });
    expect(second.data).toBe(false);
    const skipped = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(skipped).toMatchObject({ busy: 1, checked: 0 });
    expect(provider.reads).toHaveLength(0);
    // A record by the holder ends its turn.
    await db.rpc("routing_observed_record_service", {
      p_tenant_id: a.tenantId, p_adapter_status: "observed", p_observed_paused: false, p_observed_forward_to: null,
      p_in_sync: true, p_applied: false, p_error_code: null, p_audit_action: null, p_desired_paused: false,
    });
    const after = await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(after).toMatchObject({ busy: 0, checked: 1 });
    // Members and the public cannot take a turn.
    const viaMember = await owner.client.rpc("routing_claim_service", { p_tenant_id: a.tenantId, p_lease_seconds: 30 });
    expect(viaMember.error?.code).toBe("42501");
  });

  it("a suspended business is read and recorded but its provider is never changed", async () => {
    const s = await createTenant(db, "pause-s");
    try {
      await db.from("tenants").update({ voicemail_number: VM, status: "suspended" }).eq("id", s.tenantId);
      await db.from("receptionist_pauses").insert({ tenant_id: s.tenantId, kind: "manual", started_at: new Date().toISOString() });
      const provider = createFakeRouting();
      const r = await runRoutingTick(db, provider, { tenantId: s.tenantId });
      expect(r).toMatchObject({ suspended: 1, applied: 0 });
      expect(provider.applies).toHaveLength(0);
      expect(provider.reads).toEqual([s.tenantId]);
      expect(await routingRow(s.tenantId)).toMatchObject({ adapter_status: "observed", observed_paused: false, last_error_code: "suspended" });
    } finally {
      await db.from("tenants").update({ status: "active" }).eq("id", s.tenantId);
    }
  });

  it("only the named business is touched by a single-business tick", async () => {
    const provider = createFakeRouting();
    as(outsider);
    expect(await pauseNow(T)).toMatchObject({ ok: true });
    await runRoutingTick(db, provider, { tenantId: a.tenantId });
    expect(provider.reads.every((id) => id === a.tenantId)).toBe(true);
    expect(provider.state.get(b.tenantId)).toBeUndefined();
    await resumeNow(T);
  });
});
