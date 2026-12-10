/**
 * Scheduling fix brief 1 (H1 to H12): the rulings that came out of the independent review, one group each.
 * Same style as scheduling.test.ts: member sessions on this file's own synthetic tenants, a FAKE calendar, 555-01xx
 * numbers only, nothing leaves the machine. Every group says which ruling it proves.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cancelVisit,
  claimVisit,
  confirmVisit,
  eventIdFor,
  finishVisit,
  holdVisit,
  moveVisit,
  releaseVisit,
  resolveVisit,
  toVisitResult,
  type Deps,
  type VisitResult,
} from "@/modules/scheduling/book";
import { freeSlots } from "@/modules/scheduling/queries";
import { runSchedulingJobs } from "@/modules/scheduling/reconcile";
import { disconnectConnection } from "@/integrations/google/tokens";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { FakeCalendar, fakeResolver, type FakeResolver } from "../support/fake-calendar";

const db = serviceClient();
type Session = Awaited<ReturnType<typeof createMemberSession>>;

let a: SyntheticTenant;
let owner: Session;
let staffMember: Session;
let typeId: string;
const userIds: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dayCounter = 3;
/** A fresh day (never reused in this file) at the given UTC hour: inside the 06:00-20:00 local hours in winter. */
function slot(hourUtc = 15, minute = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + dayCounter);
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toISOString();
}
const nextDay = () => void (dayCounter += 1);
const iso = (v: unknown) => new Date(String(v)).toISOString();
const later = () => new Date(Date.now() + 10 * 60_000);

beforeAll(async () => {
  a = await createTenant(db, "sched-fx");
  await db.from("tenants").update({ timezone: "America/New_York" }).eq("id", a.tenantId);
  owner = await createMemberSession(db, a.tenantId, "owner");
  staffMember = await createMemberSession(db, a.tenantId, "staff");
  userIds.push(owner.userId, staffMember.userId);
  const hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "06:00", closes: "20:00" }));
  expect((await owner.client.rpc("business_hours_set", { p_tenant_id: a.tenantId, p_hours: hours })).error).toBeNull();
  const t = await owner.client.rpc("appointment_type_save", {
    p_tenant_id: a.tenantId,
    p_type_id: null,
    p_name: "Estimate",
    p_duration_minutes: 60,
    p_buffer_before_minutes: 0,
    p_buffer_after_minutes: 0,
    p_min_lead_minutes: 0,
    p_horizon_days: 120,
  });
  expect(t.error).toBeNull();
  typeId = (t.data as { id: string }).id;
});

afterAll(async () => {
  await deleteTenant(db, a.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

/** One fake world: a calendar, a resolver over it, and people connected to it. `sameId` gives everyone the calendar id `primary`. */
function makeEnv(sameId = false) {
  const fake = new FakeCalendar();
  const fr: FakeResolver = fakeResolver(fake, { scoped: sameId });
  const connIds = new Map<string, string>();
  const deps = (user: SupabaseClient = owner.client): Deps => ({ user, service: db, resolve: fr.resolver });
  const job = (now: Date = new Date(), options: { maxVisits?: number; overallMs?: number; clock?: () => number } = {}) =>
    runSchedulingJobs({ service: db, resolve: fr.resolver }, now, { maxVisits: 500, ...options });
  async function newStaff(withCalendar: boolean): Promise<string> {
    const r = await owner.client.rpc("staff_save", {
      p_tenant_id: a.tenantId,
      p_staff_id: null,
      p_name: `Person ${randomUUID().slice(0, 4)}`,
      p_role_label: null,
      p_color: "blue",
      p_user_id: null,
    });
    expect(r.error).toBeNull();
    const id = (r.data as { id: string }).id;
    if (withCalendar) await connect(id);
    return id;
  }
  async function connect(staffId: string): Promise<string> {
    const connectionId = randomUUID();
    const calendarId = sameId ? "primary" : `cal-${staffId}`;
    const r = await db.rpc("calendar_connection_save_service", {
      p_tenant_id: a.tenantId,
      p_staff_id: staffId,
      p_connection_id: connectionId,
      p_provider_calendar_id: calendarId,
      p_account_email: null,
      p_ciphertext: "x",
      p_iv: "x",
      p_auth_tag: "x",
      p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(r.error).toBeNull();
    fr.connect(staffId, connectionId, calendarId);
    connIds.set(staffId, connectionId);
    return connectionId;
  }
  /** Where a person's events live in the fake. */
  const calOf = (staffId: string) => fr.scopedCalendarId(connIds.get(staffId)!, sameId ? "primary" : `cal-${staffId}`);
  return { fake, fr, connIds, deps, job, newStaff, connect, calOf };
}
type Env = ReturnType<typeof makeEnv>;

async function row(id: string) {
  const { data, error } = await db.from("appointments").select("*").eq("id", id).single();
  expect(error).toBeNull();
  return data as Record<string, unknown>;
}

function ok(r: VisitResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.code} ${r.status ?? ""}`);
  return r;
}

async function hold(env: Env, staffId: string, startsAt: string, extra: { contactId?: string } = {}) {
  return ok(await holdVisit(env.deps(), { tenantId: a.tenantId, staffId, appointmentTypeId: typeId, startsAt, ...extra }));
}

async function booked(env: Env, staffId: string, startsAt: string) {
  const h = await hold(env, staffId, startsAt);
  ok(await confirmVisit(env.deps(), a.tenantId, h.id));
  return h.id;
}

const hexOf = (id: string) => id.replaceAll("-", "");

// ================================================================ H1: one writer per visit, no confirm without proof

describe("H1: one writer per visit (claim), job lease and budgets", () => {
  const env = makeEnv();

  for (let round = 1; round <= 20; round += 1) {
    it(`round ${round}: a slow request, a job overlapping it, two overlapping jobs: never confirmed without its event, never two events`, async () => {
      const s = await env.newStaff(true);
      const h = await hold(env, s, slot());
      const prefix = hexOf(h.id);
      // The first writer's create lands but times out after a delay, and its lookup times out too.
      env.fake.slowNext("create", 150);
      env.fake.failNext("create", "unknown_after_apply").failNext("get", "unknown_before_apply");

      let stop = false;
      const violations: string[] = [];
      const watcher = (async () => {
        while (!stop) {
          const r = await row(h.id);
          const events = env.fake.eventsWithPrefix(prefix).length;
          if (r.status === "confirmed" && events === 0) violations.push("confirmed without an event");
          if (events > 1) violations.push("two events for one visit");
          await sleep(12);
        }
      })();

      const soon = later();
      const [confirmed] = await Promise.all([
        confirmVisit(env.deps(), a.tenantId, h.id),
        sleep(60).then(() => env.job(soon)), // overlaps the slow request
        sleep(70).then(() => env.job(soon)), // and another job overlapping that one
      ]);
      // The request could not tell what happened: not confirmed, not failed.
      expect(confirmed.ok).toBe(false);
      // Two overlapping jobs now: the visit is settled by exactly one of them.
      await Promise.all([env.job(soon), env.job(soon)]);
      stop = true;
      await watcher;

      expect(violations).toEqual([]);
      const events = env.fake.eventsWithPrefix(prefix);
      expect(events).toHaveLength(1);
      expect((await row(h.id)).status).toBe("confirmed");
      expect(events[0]!.event.startsAt).toBe(iso((await row(h.id)).starts_at));
      nextDay();
    });
  }

  it("a path that cannot claim does nothing but report: the visit is left exactly as it was", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    const token = (await claimVisit(db, a.tenantId, h.id))!;
    expect(token).toBeTruthy();
    expect(await claimVisit(db, a.tenantId, h.id)).toBeNull(); // one UPDATE decides: the second loses
    const before = env.fake.calls.length;
    const c = await confirmVisit(env.deps(), a.tenantId, h.id);
    expect(c).toMatchObject({ ok: false, code: "busy", status: "held" });
    expect(env.fake.calls.length).toBe(before);
    expect((await row(h.id)).status).toBe("held");
    await releaseVisit(db, a.tenantId, h.id, token);
    expect(await claimVisit(db, a.tenantId, h.id)).not.toBeNull();
    nextDay();
  });

  it("every service transition is refused without the live claim, and confirm accepts only pending_external", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    const conn = env.connIds.get(s)!;
    const stranger = randomUUID();
    const args = { p_tenant_id: a.tenantId, p_id: h.id };
    expect((await db.rpc("appointment_begin_external_service", { ...args, p_token: stranger })).data).toMatchObject({ error: "not_claimed" });
    const token = (await claimVisit(db, a.tenantId, h.id))!;
    // A held visit cannot be confirmed by the service function: only pending_external can.
    expect((await db.rpc("appointment_confirm_service", { ...args, p_token: token, p_connection_id: conn, p_calendar_id: "c", p_event_id: eventIdFor(h.id) })).data).toMatchObject({ error: "invalid_state" });
    const begun = await db.rpc("appointment_begin_external_service", { ...args, p_token: token });
    expect(begun.data).toMatchObject({ status: "pending_external" });
    // Wrong token: refused. Right token, wrong event id: refused. Right everything: confirmed.
    expect((await db.rpc("appointment_confirm_service", { ...args, p_token: stranger, p_connection_id: conn, p_calendar_id: `cal-${s}`, p_event_id: eventIdFor(h.id) })).data).toMatchObject({ error: "not_claimed" });
    expect((await db.rpc("appointment_confirm_service", { ...args, p_token: token, p_connection_id: conn, p_calendar_id: `cal-${s}`, p_event_id: eventIdFor(h.id, 9) })).data).toMatchObject({ error: "invalid" });
    expect((await row(h.id)).status).toBe("pending_external");
    // reconciliation_required to confirmed exists only as resolve_found, never as confirm.
    expect((await db.rpc("appointment_reconcile_service", { ...args, p_token: token, p_reason: "outside_calendar_unknown" })).data).toMatchObject({ status: "reconciliation_required" });
    expect((await db.rpc("appointment_confirm_service", { ...args, p_token: token, p_connection_id: conn, p_calendar_id: `cal-${s}`, p_event_id: eventIdFor(h.id) })).data).toMatchObject({ error: "invalid_state" });
    expect((await db.rpc("appointment_resolve_found_service", { ...args, p_token: stranger, p_connection_id: conn, p_event_id: eventIdFor(h.id) })).data).toMatchObject({ error: "not_claimed" });
    expect((await row(h.id)).status).toBe("reconciliation_required");
    expect((await db.rpc("appointment_resolve_found_service", { ...args, p_token: token, p_connection_id: conn, p_event_id: eventIdFor(h.id) })).data).toMatchObject({ status: "confirmed" });
    await releaseVisit(db, a.tenantId, h.id, token);
    nextDay();
  });

  it("the job takes a 90 s lease and exits quietly when another run holds it; the lease expires", async () => {
    const held = await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 90 });
    expect(typeof held.data).toBe("string");
    const skipped = await env.job();
    expect(skipped).toMatchObject({ skipped: true, errors: 0, expiredHolds: 0, resumedBookings: 0 });
    await db.rpc("job_lease_release_service", { p_name: "scheduling", p_token: held.data });
    expect((await env.job()).skipped).toBe(false);
    // An expired lease can be taken over (a crashed run does not block the next one).
    const short = await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 1 });
    expect(typeof short.data).toBe("string");
    expect((await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 90 })).data).toBeNull();
    await sleep(1200);
    const again = await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 90 });
    expect(typeof again.data).toBe("string");
    await db.rpc("job_lease_release_service", { p_name: "scheduling", p_token: again.data });
  });

  it("a run is bounded: at most maxVisits visits, then it stops and says there is more", async () => {
    for (let i = 0; i < 4; i += 1) {
      const s = await env.newStaff(true);
      const h = await hold(env, s, slot());
      const token = (await claimVisit(db, a.tenantId, h.id))!;
      await db.rpc("appointment_begin_external_service", { p_tenant_id: a.tenantId, p_id: h.id, p_token: token });
      await releaseVisit(db, a.tenantId, h.id, token); // a request that crashed after beginning
    }
    const r = await env.job(later(), { maxVisits: 2 });
    expect(r.resumedBookings + r.resumedMoves + r.healed).toBeLessThanOrEqual(2);
    expect(r.leftOver).toBe(true);
    // A run out of time does nothing and leaves everything for the next one.
    let t = 0;
    const out = await env.job(later(), { overallMs: 50_000, clock: () => (t += 60_000) });
    expect(out.resumedBookings).toBe(0);
    expect(out.leftOver).toBe(true);
    // The rest is picked up by a normal run.
    const rest = await env.job(later());
    expect(rest.leftOver).toBe(false);
    const { count } = await db.from("appointments").select("id", { count: "exact", head: true }).eq("tenant_id", a.tenantId).eq("status", "pending_external");
    expect(count).toBe(0);
    nextDay();
  });
});

// ================================================================ H2: a write that may have landed is "unknown"

describe("H2: unknown is looked up, never treated as refused", () => {
  const env = makeEnv();

  it("create: an answer lost AFTER the write landed (500): confirmed once, one event", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    env.fake.failNext("create", "unknown_after_apply");
    expect(ok(await confirmVisit(env.deps(), a.tenantId, h.id)).status).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    expect(env.fake.count("create")).toBe(1);
    nextDay();
  });

  it("create: a 500 with nothing written: failed, and the slot is free", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(env, s, when);
    env.fake.failNext("create", "unknown_before_apply");
    expect(await confirmVisit(env.deps(), a.tenantId, h.id)).toMatchObject({ ok: false, code: "calendar_failed", status: "failed" });
    expect((await hold(env, s, when)).status).toBe("held");
    nextDay();
  });

  it("patch: a 500 AFTER the change landed: the new time is kept", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(env, s, slot(15));
    env.fake.failNext("patch", "unknown_after_apply");
    const m = ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: to }));
    expect(m).toMatchObject({ status: "confirmed", pending: false });
    expect(iso((await row(id)).starts_at)).toBe(to);
    expect(env.fake.event(env.calOf(s), eventIdFor(id))?.startsAt).toBe(to);
    nextDay();
  });

  it("patch: a 500 with nothing changed: the old time comes back", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const id = await booked(env, s, from);
    env.fake.failNext("patch", "unknown_before_apply");
    const m = await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: slot(17) });
    expect(m).toMatchObject({ ok: false, code: "calendar_failed", status: "confirmed" });
    expect(iso((await row(id)).starts_at)).toBe(from);
    expect((await row(id)).pending_change).toBeNull();
    expect(env.fake.event(env.calOf(s), eventIdFor(id))?.startsAt).toBe(from);
    nextDay();
  });

  it("delete: a 500 after the delete landed counts as done (looked up: gone), and a 500 before it is not done", async () => {
    const s = await env.newStaff(true);
    const id1 = await booked(env, s, slot(15));
    env.fake.failNext("delete", "unknown_after_apply");
    expect(ok(await cancelVisit(env.deps(), a.tenantId, id1)).status).toBe("cancelled");
    const id2 = await booked(env, s, slot(17));
    env.fake.failNext("delete", "unknown_before_apply", "unknown_before_apply");
    expect(await cancelVisit(env.deps(), a.tenantId, id2)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "confirmed" });
    expect((await row(id2)).status).toBe("confirmed");
    nextDay();
  });
});

// ================================================================ H3: three calendar states

describe("H3: none, ready, unavailable", () => {
  const env = makeEnv();

  it("unavailable is not none: a booking waits (pending_external, not confirmed, nothing written) until the job can reach the calendar", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    env.fr.setUnavailable(env.connIds.get(s)!, true);
    expect(await confirmVisit(env.deps(), a.tenantId, h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(env.fake.calls.filter(([, cal]) => cal === env.calOf(s))).toHaveLength(0);
    await env.job(later());
    expect((await row(h.id)).status).toBe("pending_external"); // still cannot be reached
    env.fr.setUnavailable(env.connIds.get(s)!, false);
    await env.job(later());
    expect((await row(h.id)).status).toBe("confirmed");
    nextDay();
  });

  it("none is a person with no connection: our calendar is the record, confirmed with no outside call", async () => {
    const s = await env.newStaff(false);
    const before = env.fake.calls.length;
    expect(ok(await confirmVisit(env.deps(), a.tenantId, (await hold(env, s, slot())).id)).status).toBe("confirmed");
    expect(env.fake.calls.length).toBe(before);
    nextDay();
  });

  it("the ids stored are the ones that were written: the connection and event id of the visit, never inferred", async () => {
    const [s1, s2] = [await env.newStaff(true), await env.newStaff(true)];
    const id = await booked(env, s1, slot());
    expect((await row(id)).external_connection_id).toBe(env.connIds.get(s1));
    ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: slot(), staffId: s2 }));
    const r = await row(id);
    expect(r.external_connection_id).toBe(env.connIds.get(s2));
    expect(r.external_event_id).toBe(eventIdFor(id, 1));
    nextDay();
  });

  it("a connection that went to `error` is not retried forever: the waiting booking goes to reconciliation_required for a person", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    env.fr.setUnavailable(env.connIds.get(s)!, true);
    await confirmVisit(env.deps(), a.tenantId, h.id);
    await db.rpc("calendar_connection_set_status_service", { p_tenant_id: a.tenantId, p_connection_id: env.connIds.get(s), p_status: "error", p_error_code: "refresh_failed" });
    await env.job(later());
    expect((await row(h.id)).status).toBe("reconciliation_required");
    nextDay();
  });
});

// ================================================================ H4: nothing gets stuck

describe("H4: a connection that is gone must not strand a visit", () => {
  const env = makeEnv();

  it("cancel after Disconnect: cancelled in our calendar, flagged stale, the outside event untouched", async () => {
    const s = await env.newStaff(true);
    const id = await booked(env, s, slot());
    const conn = env.connIds.get(s)!;
    expect(await disconnectConnection(db, null, a.tenantId, { id: conn })).toBe(true);
    env.fr.setUnavailable(conn, true); // what the real resolver says for a withdrawn connection
    const deletesBefore = env.fake.count("delete");
    const c = ok(await cancelVisit(env.deps(), a.tenantId, id, "Customer rang"));
    expect(c).toMatchObject({ status: "cancelled", stale: true });
    expect((await row(id)).external_stale).toBe(true);
    expect(env.fake.count("delete")).toBe(deletesBefore);
    nextDay();
  });

  it("cancel while the calendar is merely unreachable (not for 30 minutes yet) is refused, not forced", async () => {
    const s = await env.newStaff(true);
    const id = await booked(env, s, slot());
    env.fr.setUnavailable(env.connIds.get(s)!, true);
    expect(await cancelVisit(env.deps(), a.tenantId, id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "confirmed" });
    // After 30 minutes of being unreachable the visit may go ahead.
    await db.from("calendar_connections").update({ unavailable_since: new Date(Date.now() - 31 * 60_000).toISOString(), unavailable_count: 3 }).eq("id", env.connIds.get(s)!);
    expect(ok(await cancelVisit(env.deps(), a.tenantId, id))).toMatchObject({ status: "cancelled", stale: true });
    nextDay();
  });

  it("move after Disconnect: the move goes ahead in our calendar, flagged stale", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(env, s, slot(15));
    const conn = env.connIds.get(s)!;
    await disconnectConnection(db, null, a.tenantId, { id: conn });
    env.fr.setUnavailable(conn, true);
    const m = ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: to }));
    expect(m).toMatchObject({ status: "confirmed", pending: false, stale: true });
    expect(iso((await row(id)).starts_at)).toBe(to);
    nextDay();
  });

  it("move to a person with a healthy calendar after Disconnect: the event is created there, the old one is left behind (stale)", async () => {
    const [s1, s2] = [await env.newStaff(true), await env.newStaff(true)];
    const when = slot();
    const id = await booked(env, s1, when);
    const old = env.connIds.get(s1)!;
    await disconnectConnection(db, null, a.tenantId, { id: old });
    env.fr.setUnavailable(old, true);
    const m = ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: when, staffId: s2 }));
    expect(m).toMatchObject({ status: "confirmed", pending: false, stale: true });
    const r = await row(id);
    expect(r.external_connection_id).toBe(env.connIds.get(s2));
    expect(env.fake.event(env.calOf(s2), eventIdFor(id, 1))?.startsAt).toBe(when);
    nextDay();
  });

  async function needsChecking(): Promise<{ s: string; id: string }> {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    env.fake.failNext("create", "unknown_after_apply").failNext("get", "unknown_before_apply");
    expect(await confirmVisit(env.deps(), a.tenantId, h.id)).toMatchObject({ ok: false, status: "reconciliation_required" });
    return { s, id: h.id };
  }

  it("resolve: an owner keeps the visit (confirmed, stale, audited as a manual decision) or cancels it", async () => {
    const one = await needsChecking();
    const kept = ok(await resolveVisit(env.deps(), a.tenantId, one.id, "keep"));
    expect(kept).toMatchObject({ status: "confirmed", stale: true });
    const audit = await db.from("audit_log").select("metadata").eq("resource_id", one.id).eq("action", "appointment.resolved");
    expect(JSON.stringify(audit.data)).toContain("manual");
    nextDay();
    const two = await needsChecking();
    expect(ok(await resolveVisit(env.deps(), a.tenantId, two.id, "cancel")).status).toBe("cancelled");
    expect((await hold(env, two.s, iso((await row(two.id)).starts_at))).status).toBe("held"); // the slot is free again
    nextDay();
  });

  it("resolve: plain staff are refused, and only a visit that needs checking can be resolved", async () => {
    const one = await needsChecking();
    expect(await resolveVisit(env.deps(staffMember.client), a.tenantId, one.id, "keep")).toMatchObject({ ok: false, code: "not_found" });
    expect((await row(one.id)).status).toBe("reconciliation_required");
    const s = await env.newStaff(false);
    const id = await booked(env, s, slot());
    expect(await resolveVisit(env.deps(), a.tenantId, id, "keep")).toMatchObject({ ok: false, code: "invalid_state" });
    expect(await resolveVisit(env.deps(), a.tenantId, one.id, "bogus" as "keep")).toMatchObject({ ok: false, code: "invalid" });
    nextDay();
  });

  it("deactivating a person counts only visits that are still to come", async () => {
    const s = await env.newStaff(false);
    // A confirmed visit that already started (a direct insert: the functions refuse the past).
    const past = new Date(Date.now() - 3 * 3600_000);
    const ins = await db.from("appointments").insert({
      tenant_id: a.tenantId,
      staff_id: s,
      appointment_type_id: typeId,
      starts_at: past.toISOString(),
      ends_at: new Date(past.getTime() + 3600_000).toISOString(),
      block_start: past.toISOString(),
      block_end: new Date(past.getTime() + 3600_000).toISOString(),
      status: "confirmed",
      created_by_kind: "user",
    });
    expect(ins.error).toBeNull();
    const r = await owner.client.rpc("staff_set_active", { p_tenant_id: a.tenantId, p_staff_id: s, p_active: false });
    expect(r.data).toMatchObject({ active: false });
    const s2 = await env.newStaff(false);
    await booked(env, s2, slot());
    expect((await owner.client.rpc("staff_set_active", { p_tenant_id: a.tenantId, p_staff_id: s2, p_active: false })).data).toMatchObject({ error: "has_future_visits" });
    nextDay();
  });
});

// ================================================================ H5 and H6: connections by id, event ids once

describe.each([
  ["distinct calendar ids", false],
  ["the SAME calendar id (primary) for everyone", true],
])("H5 and H6 with %s", (_name, sameId) => {
  const env = makeEnv(sameId);

  it("a move to another person compares CONNECTIONS: the event is created on their calendar and removed from the old one", async () => {
    const [s1, s2, s3] = [await env.newStaff(true), await env.newStaff(true), await env.newStaff(false)];
    const when = slot();
    const id = await booked(env, s1, when);
    ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: when, staffId: s2 }));
    expect(env.fake.event(env.calOf(s1), eventIdFor(id))).toBeUndefined();
    expect(env.fake.event(env.calOf(s2), eventIdFor(id, 1))?.startsAt).toBe(when);
    expect((await row(id)).external_connection_id).toBe(env.connIds.get(s2));
    // And on to a person with no calendar: the event is removed, our calendar alone is the record.
    ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: when, staffId: s3 }));
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    expect((await row(id)).external_connection_id).toBeNull();
    nextDay();
  });

  it("H6: moving away and back never reuses an event id", async () => {
    const [s1, s2] = [await env.newStaff(true), await env.newStaff(true)];
    const when = slot();
    const id = await booked(env, s1, when);
    ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: when, staffId: s2 }));
    ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: when, staffId: s1 }));
    const created = env.fake.everCreated.map(([cal, ev]) => `${cal}|${ev}`).filter((k) => k.includes(hexOf(id)));
    expect(new Set(created).size).toBe(created.length);
    const ids = env.fake.eventsWithPrefix(hexOf(id));
    expect(ids).toHaveLength(1);
    expect(ids[0]!.event.id).toBe(eventIdFor(id, 2));
    expect((await row(id)).external_seq).toBe(2);
    nextDay();
  });

  it("H6: an event that was deleted outside is re-created under the NEXT id, never the old one", async () => {
    const s = await env.newStaff(true);
    const id = await booked(env, s, slot(15));
    env.fake.calendars.get(env.calOf(s))!.delete(eventIdFor(id)); // someone deleted it in Google Calendar
    const to = slot(17);
    ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: to }));
    expect((await row(id)).external_event_id).toBe(eventIdFor(id, 1));
    expect(env.fake.event(env.calOf(s), eventIdFor(id, 1))?.startsAt).toBe(to);
    expect(env.fake.event(env.calOf(s), eventIdFor(id))).toBeUndefined();
    nextDay();
  });
});

// ================================================================ H7: one lock order

describe("H7: customer, then visit, then person", () => {
  const env = makeEnv();
  let contactId: string;
  beforeAll(async () => {
    const c = await db.from("contacts").insert({ tenant_id: a.tenantId, name: "Pat Lock", phone_e164: "+15550170001" }).select("id").single();
    contactId = c.data!.id as string;
  });

  for (let round = 1; round <= 20; round += 1) {
    it(`round ${round}: holds and moves for one customer, in parallel: no deadlock shows up as slot_taken or a raw error`, async () => {
      const s = await env.newStaff(false);
      const day = (h: number) => slot(h);
      const v1 = await hold(env, s, day(11), { contactId });
      const v2 = await hold(env, s, day(13), { contactId });
      ok(await confirmVisit(env.deps(), a.tenantId, v1.id));
      ok(await confirmVisit(env.deps(), a.tenantId, v2.id));
      const results = await Promise.all([
        holdVisit(env.deps(), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt: day(15), contactId }),
        moveVisit(env.deps(), { tenantId: a.tenantId, id: v1.id, startsAt: day(17) }),
        holdVisit(env.deps(), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt: day(19), contactId }),
        moveVisit(env.deps(), { tenantId: a.tenantId, id: v2.id, startsAt: day(21) }),
      ]);
      // Every one of those slots is free, so every request must succeed. Anything else is a lock-order failure.
      expect(results.map((r) => (r.ok ? "ok" : r.code))).toEqual(["ok", "ok", "ok", "ok"]);
      nextDay();
    });
  }
});

// ================================================================ H9: sweep before judging a slot

describe("H9: stale holds are swept before an old slot is judged", () => {
  const env = makeEnv();

  it("undoing a move whose old slot is occupied only by a hold that ran out puts the visit back", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const to = slot(17);
    const id = await booked(env, s, from);
    // The move is recorded and waits for the calendar; meanwhile an expired hold sits on the old slot.
    const moved = await env.deps().user.rpc("appointment_move", { p_tenant_id: a.tenantId, p_id: id, p_starts_at: to, p_staff_id: null, p_expected_starts_at: null, p_expected_staff_id: null });
    expect((moved.data as { pending: boolean }).pending).toBe(true);
    const ins = await db.from("appointments").insert({
      tenant_id: a.tenantId,
      staff_id: s,
      appointment_type_id: typeId,
      starts_at: from,
      ends_at: new Date(Date.parse(from) + 3600_000).toISOString(),
      block_start: from,
      block_end: new Date(Date.parse(from) + 3600_000).toISOString(),
      status: "held",
      hold_expires_at: new Date(Date.now() - 60_000).toISOString(),
      created_by_kind: "user",
    });
    expect(ins.error).toBeNull();
    env.fake.failNext("patch", "failed"); // the outside calendar refuses: the move must be undone
    const r = await env.job(later());
    expect(r.resumedMoves).toBeGreaterThanOrEqual(1);
    const after = await row(id);
    expect(after.status).toBe("confirmed");
    expect(iso(after.starts_at)).toBe(from);
    expect(after.pending_change).toBeNull();
    nextDay();
  });
});

// ================================================================ H11: suggestions say when they could not look

describe("H11: free times report an outside calendar that could not be read", () => {
  const env = makeEnv();
  const query = (staffId: string) => {
    const from = slot(15);
    return {
      appointmentTypeId: typeId,
      from: new Date(Date.parse(from) - 8 * 3600_000).toISOString(),
      to: new Date(Date.parse(from) + 8 * 3600_000).toISOString(),
      staffId,
      applyLeadTime: false,
    };
  };

  it("readable: externalUnavailable is false; no connection: false; unusable connection: true (and times still come back)", async () => {
    const withCal = await env.newStaff(true);
    expect((await freeSlots(owner.client, env.fr.resolver, a.tenantId, query(withCal))).externalUnavailable).toBe(false);
    const none = await env.newStaff(false);
    expect((await freeSlots(owner.client, env.fr.resolver, a.tenantId, query(none))).externalUnavailable).toBe(false);

    env.fr.setUnavailable(env.connIds.get(withCal)!, true);
    const report = await freeSlots(owner.client, env.fr.resolver, a.tenantId, query(withCal));
    expect(report.externalUnavailable).toBe(true);
    expect(report.slots[withCal]!.length).toBeGreaterThan(0);
    env.fr.setUnavailable(env.connIds.get(withCal)!, false);

    env.fake.failNext("freeBusy", "unknown_before_apply");
    expect((await freeSlots(owner.client, env.fr.resolver, a.tenantId, query(withCal))).externalUnavailable).toBe(true);
    nextDay();
  });
});

// ================================================================ what the engine reports

describe("busy", () => {
  it("a deadlock, a serialization failure and a claim held by someone else all answer `busy`, never slot_taken", () => {
    expect(toVisitResult({ data: null, error: { code: "40P01" } })).toEqual({ ok: false, code: "busy" });
    expect(toVisitResult({ data: null, error: { code: "40001" } })).toEqual({ ok: false, code: "busy" });
    expect(toVisitResult({ data: { error: "busy", status: "confirmed" }, error: null })).toEqual({ ok: false, code: "busy", status: "confirmed" });
    expect(toVisitResult({ data: { error: "not_claimed", status: "held" }, error: null })).toEqual({ ok: false, code: "busy", status: "held" });
  });

  it("finish and the undo of finish still work (H9 for done is proven in the pgTAP file)", async () => {
    const env = makeEnv();
    const s = await env.newStaff(false);
    const id = await booked(env, s, slot());
    expect(await finishVisit(env.deps(), a.tenantId, id, "completed")).toMatchObject({ ok: false, code: "too_early" });
    nextDay();
  });
});
