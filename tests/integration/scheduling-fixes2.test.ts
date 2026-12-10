/**
 * Scheduling fix brief 2 (J1, J2, J3, J5, J6, J7 and the tests the re-review found missing).
 * Same style as scheduling-fixes.test.ts: member sessions on this file's own synthetic tenant, a FAKE calendar,
 * nothing leaves the machine. Every group says which ruling it proves.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cancelVisit,
  claimVisit,
  confirmVisit,
  eventIdFor,
  holdVisit,
  moveVisit,
  releaseVisit,
  resolveVisit,
  resumeChange,
  settleNew,
  settleUnclear,
  withClaim,
  type Deps,
  type VisitResult,
} from "@/modules/scheduling/book";
import { runSchedulingJobs } from "@/modules/scheduling/reconcile";
import { googleResolver } from "@/modules/scheduling/resolver";
import { createTokenSource, type GoogleConfig } from "@/integrations/google/tokens";
import { randomBytes } from "node:crypto";
import { vi } from "vitest";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { FakeCalendar, fakeResolver, type FakeResolver } from "../support/fake-calendar";
import { ownerSql } from "../support/owner-sql";

const db = serviceClient();
type Session = Awaited<ReturnType<typeof createMemberSession>>;

let a: SyntheticTenant;
let owner: Session;
let typeId: string;
const userIds: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dayCounter = 5;
/** A fresh day (never reused in this file) at the given UTC hour: inside the 06:00-20:00 local hours. */
function slot(hourUtc = 15, minute = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + dayCounter);
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toISOString();
}
const nextDay = () => void (dayCounter += 1);
const iso = (v: unknown) => new Date(String(v)).toISOString();
/** A clock ten minutes ahead: past the job's 2 minute "a request is still working" cutoff. */
const later = () => new Date(Date.now() + 10 * 60_000);
const hexOf = (id: string) => id.replaceAll("-", "");

beforeAll(async () => {
  a = await createTenant(db, "sched-fx2");
  await db.from("tenants").update({ timezone: "America/New_York" }).eq("id", a.tenantId);
  owner = await createMemberSession(db, a.tenantId, "owner");
  userIds.push(owner.userId);
  quiesceOthers(); // a clean slate: the job works on every tenant, and earlier runs may have left visits waiting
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
    p_horizon_days: 150,
  });
  expect(t.error).toBeNull();
  typeId = (t.data as { id: string }).id;
});

afterAll(async () => {
  quiesce("true"); // leave nothing waiting for the job (a tenant with audit rows cannot be deleted)
  await deleteTenant(db, a.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

/** One fake world. `budgetMs` puts the real call budget (and its abort signal) in front of the fake calendar. */
function makeEnv(options: { sameId?: boolean; budgetMs?: number } = {}) {
  const sameId = options.sameId ?? false;
  const fake = new FakeCalendar();
  const fr: FakeResolver = fakeResolver(fake, { scoped: sameId, budgetMs: options.budgetMs });
  const connIds = new Map<string, string>();
  const deps = (user: SupabaseClient = owner.client): Deps => ({ user, service: db, resolve: fr.resolver });
  const job = (now: Date = new Date(), jobOptions: { maxVisits?: number; overallMs?: number; clock?: () => number } = {}) =>
    runSchedulingJobs({ service: db, resolve: fr.resolver }, now, { maxVisits: 500, ...jobOptions });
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
  /** Connects (or reconnects: a NEW connection id every time) and returns the connection id. */
  async function connect(staffId: string, calendar?: string): Promise<string> {
    const connectionId = randomUUID();
    const calendarId = calendar ?? (sameId ? "primary" : `cal-${staffId}`);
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
    expect(r.data).toMatchObject({ id: connectionId });
    fr.connect(staffId, connectionId, calendarId);
    connIds.set(staffId, connectionId);
    return connectionId;
  }
  const calOf = (staffId: string) => fr.scopedCalendarId(connIds.get(staffId)!, sameId ? "primary" : `cal-${staffId}`);
  return { fake, fr, connIds, deps, job, newStaff, connect, calOf };
}
type Env = ReturnType<typeof makeEnv>;

async function row(id: string) {
  const { data, error } = await db.from("appointments").select("*").eq("id", id).single();
  expect(error).toBeNull();
  return data as Record<string, unknown> & { external_seq: number; external_event_id: string | null; external_connection_id: string | null };
}

function ok(r: VisitResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.code} ${r.status ?? ""}`);
  return r;
}

async function hold(env: Env, staffId: string, startsAt: string) {
  return ok(await holdVisit(env.deps(), { tenantId: a.tenantId, staffId, appointmentTypeId: typeId, startsAt }));
}

async function booked(env: Env, staffId: string, startsAt: string) {
  const h = await hold(env, staffId, startsAt);
  ok(await confirmVisit(env.deps(), a.tenantId, h.id));
  return h.id;
}

/** Makes the 2 minute wait of a timed-out call over, as if two minutes had passed. */
function recheckNow(id: string) {
  ownerSql(`update public.appointments set recheck_after = now() - interval '1 second' where id = '${id}' and recheck_after is not null`);
}

/**
 * Other test files leave unsettled visits behind in the shared local database (tenants with audit rows cannot be
 * deleted), and the job works on every tenant, oldest first. A test about the job's budget first settles those, so it
 * is about its own visits only.
 */
function quiesce(tenantTest: string) {
  ownerSql(
    `select set_config('app.appointment_write', 'on', true);
     update public.appointments set status = 'failed', recheck_after = null, recheck_op = null
       where ${tenantTest} and status in ('pending_external', 'reconciliation_required');
     update public.appointments set pending_change = null
       where ${tenantTest} and status = 'confirmed' and pending_change is not null;`,
  );
}
const quiesceOthers = () => quiesce(`tenant_id <> '${a.tenantId}'`);

/** Marks a connection as unreachable for 31 minutes and three failed attempts: dead by the rule of J3. */
async function makeDead(connectionId: string, attempts = 3) {
  const r = await db
    .from("calendar_connections")
    .update({ unavailable_since: new Date(Date.now() - 31 * 60_000).toISOString(), unavailable_count: attempts })
    .eq("id", connectionId);
  expect(r.error).toBeNull();
}

async function availability(connectionId: string) {
  const r = await db.from("calendar_connections").select("status, unavailable_since, unavailable_count").eq("id", connectionId).single();
  expect(r.error).toBeNull();
  return r.data as { status: string; unavailable_since: string | null; unavailable_count: number };
}

// ================================================================ J1: a timed-out call cannot send later, and its lookup is not trusted at once

describe("J1: a call that ran out of time is unresolved for two minutes", () => {
  const env = makeEnv({ budgetMs: 120 });

  it("slow refresh, then a late create: no orphan event, no freed slot, no failed visit until a lookup after the wait", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(env, s, when);
    const prefix = hexOf(h.id);
    env.fake.slowNext("create", 400); // the token refresh is slow: the create has not been sent when the budget runs out
    const r = await confirmVisit(env.deps(), a.tenantId, h.id);
    expect(r).toMatchObject({ ok: false, status: "pending_external" });
    const after = await row(h.id);
    expect(after.status).toBe("pending_external");
    expect(after.recheck_op).toBe("create");
    expect(new Date(String(after.recheck_after)).getTime()).toBeGreaterThan(Date.now() + 90_000);
    // The slot is still blocked: nobody else can take it while the answer is unknown.
    expect(await holdVisit(env.deps(), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt: when })).toMatchObject({ ok: false, code: "slot_taken" });
    // The late create never goes out: no orphan event, ever.
    await sleep(550);
    expect(env.fake.eventsWithPrefix(prefix)).toHaveLength(0);
    // A lookup before the wait is over does nothing at all.
    const gets = env.fake.count("get");
    const early = await settleNew(env.deps(), a.tenantId, h.id);
    expect(early).toMatchObject({ ok: false, status: "pending_external" });
    expect(env.fake.count("get")).toBe(gets);
    expect((await row(h.id)).status).toBe("pending_external");
    // After the wait a lookup that starts later may conclude "not there": the booking failed and the slot is free.
    recheckNow(h.id);
    await env.job(later());
    expect((await row(h.id)).status).toBe("failed");
    expect((await hold(env, s, when)).status).toBe("held");
    expect(env.fake.eventsWithPrefix(prefix)).toHaveLength(0);
    nextDay();
  });

  it("a create that WAS sent and lands late: not failed at once; after the wait it is found and confirmed, once", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    const prefix = hexOf(h.id);
    env.fake.landLateNext("create", 400); // sent; Google carries it out after our budget ran out
    const r = await confirmVisit(env.deps(), a.tenantId, h.id);
    expect(r).toMatchObject({ ok: false, status: "pending_external" });
    await sleep(550);
    expect(env.fake.eventsWithPrefix(prefix)).toHaveLength(1);
    expect((await row(h.id)).status).toBe("pending_external");
    recheckNow(h.id);
    await env.job(later());
    const done = await row(h.id);
    expect(done.status).toBe("confirmed");
    expect(env.fake.eventsWithPrefix(prefix)).toHaveLength(1);
    expect(done.external_event_id).toBe(eventIdFor(h.id));
    nextDay();
  });

  it("the database refuses to fail a visit before its wait is over (the guard under the engine)", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    env.fake.slowNext("create", 400);
    await confirmVisit(env.deps(), a.tenantId, h.id);
    const token = (await claimVisit(db, a.tenantId, h.id))!;
    const refused = await db.rpc("appointment_fail_service", { p_tenant_id: a.tenantId, p_id: h.id, p_token: token, p_code: "provider_failed" });
    expect(refused.data).toMatchObject({ error: "recheck_pending" });
    expect((await row(h.id)).status).toBe("pending_external");
    await releaseVisit(db, a.tenantId, h.id, token);
    await sleep(450);
    nextDay();
  });

  it("slow patch that is never sent: reconciliation_required (not reverted at once); after the wait the old time is found and the move is undone", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const to = slot(17);
    const id = await booked(env, s, from);
    env.fake.slowNext("patch", 400);
    const m = await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: to });
    expect(m).toMatchObject({ ok: false, status: "reconciliation_required" });
    const mid = await row(id);
    expect(mid.status).toBe("reconciliation_required");
    expect(mid.recheck_op).toBe("patch");
    expect(iso(mid.starts_at)).toBe(to); // the new time still blocks, nothing was reverted
    await sleep(550);
    expect(env.fake.event(env.calOf(s), eventIdFor(id))?.startsAt).toBe(from); // the late patch never went out
    recheckNow(id);
    await env.job(later());
    const back = await row(id);
    expect(back.status).toBe("confirmed");
    expect(iso(back.starts_at)).toBe(from);
    expect(back.pending_change).toBeNull();
    expect(env.fake.event(env.calOf(s), eventIdFor(id))?.startsAt).toBe(from);
    nextDay();
  });

  it("slow patch that lands late: never a confirmed visit at a time the calendar does not show", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const to = slot(17);
    const id = await booked(env, s, from);
    const key = env.calOf(s);
    const violations: string[] = [];
    let stop = false;
    const watcher = (async () => {
      while (!stop) {
        const r = await row(id);
        const ev = env.fake.event(key, eventIdFor(id));
        if (r.status === "confirmed" && r.pending_change === null && ev && iso(r.starts_at) !== ev.startsAt) violations.push(`${iso(r.starts_at)} vs ${ev.startsAt}`);
        await sleep(10);
      }
    })();
    env.fake.landLateNext("patch", 400);
    const m = await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: to });
    expect(m).toMatchObject({ ok: false, status: "reconciliation_required" });
    await sleep(550);
    expect(env.fake.event(key, eventIdFor(id))?.startsAt).toBe(to); // it did land
    recheckNow(id);
    await env.job(later());
    stop = true;
    await watcher;
    expect(violations).toEqual([]);
    const done = await row(id);
    expect(done.status).toBe("confirmed");
    expect(iso(done.starts_at)).toBe(to);
    expect(done.pending_change).toBeNull();
    nextDay();
  });

  it("slow delete: the cancel is unresolved (needs checking), not forced; after the wait a still-there event means it did not land", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const id = await booked(env, s, when);
    env.fake.slowNext("delete", 400);
    const c = await cancelVisit(env.deps(), a.tenantId, id);
    expect(c).toMatchObject({ ok: false, code: "calendar_unavailable", status: "reconciliation_required" });
    const mid = await row(id);
    expect(mid.recheck_op).toBe("delete");
    await sleep(550);
    expect(env.fake.event(env.calOf(s), eventIdFor(id))?.startsAt).toBe(when);
    recheckNow(id);
    await env.job(later());
    expect((await row(id)).status).toBe("confirmed"); // the delete never went out: the visit stands
    nextDay();
  });

  it("slow delete that lands late: the event is gone, and the visit waits for the owner (never failed, never silently cancelled)", async () => {
    const s = await env.newStaff(true);
    const id = await booked(env, s, slot());
    env.fake.landLateNext("delete", 400);
    expect(await cancelVisit(env.deps(), a.tenantId, id)).toMatchObject({ ok: false, status: "reconciliation_required" });
    await sleep(550);
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    recheckNow(id);
    await env.job(later());
    expect((await row(id)).status).toBe("reconciliation_required");
    expect(ok(await resolveVisit(env.deps(), a.tenantId, id, "cancel")).status).toBe("cancelled");
    nextDay();
  });
});

// ================================================================ J2: "unavailable" after a ready lookup must not hang forever

describe("J2: every unavailable answer asks whether the connection is dead", () => {
  const env = makeEnv();

  it("a new booking: the step answers unavailable on a dead connection: a person decides (keep or cancel), no hang", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    await makeDead(env.connIds.get(s)!);
    env.fake.failAlways("create", "unavailable");
    const r = await confirmVisit(env.deps(), a.tenantId, h.id);
    expect(r).toMatchObject({ ok: false, status: "reconciliation_required" });
    env.fake.clearFaults();
    // The owner decides: cancel is not refused.
    expect(ok(await resolveVisit(env.deps(), a.tenantId, h.id, "cancel")).status).toBe("cancelled");
    nextDay();
  });

  it("a new booking: unavailable on a connection that is NOT dead waits and is retried by a later run", async () => {
    const s = await env.newStaff(true);
    const h = await hold(env, s, slot());
    env.fake.failNext("create", "unavailable");
    expect(await confirmVisit(env.deps(), a.tenantId, h.id)).toMatchObject({ ok: false, status: "pending_external" });
    await env.job(later());
    expect((await row(h.id)).status).toBe("confirmed");
    nextDay();
  });

  it("a move: the patch answers unavailable on a dead connection: the move goes ahead in our calendar, flagged stale", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(env, s, slot(15));
    await makeDead(env.connIds.get(s)!);
    env.fake.failAlways("patch", "unavailable");
    const m = ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: to }));
    expect(m).toMatchObject({ status: "confirmed", pending: false, stale: true });
    expect(iso((await row(id)).starts_at)).toBe(to);
    env.fake.clearFaults();
    nextDay();
  });

  it("a move: the patch answers unavailable on a healthy connection: still waiting, a later run finishes it", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(env, s, slot(15));
    env.fake.failNext("patch", "unavailable");
    expect(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: to })).toMatchObject({ ok: false, status: "confirmed" });
    expect((await row(id)).pending_change).not.toBeNull();
    await env.job(later());
    const done = await row(id);
    expect(done.pending_change).toBeNull();
    expect(env.fake.event(env.calOf(s), eventIdFor(id))?.startsAt).toBe(to);
    nextDay();
  });

  it("a cancel: the delete answers unavailable on a dead connection: cancelled in our calendar, stale; on a healthy one it is refused", async () => {
    const s = await env.newStaff(true);
    const healthy = await booked(env, s, slot(15));
    env.fake.failNext("delete", "unavailable");
    expect(await cancelVisit(env.deps(), a.tenantId, healthy)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "confirmed" });
    const dead = await booked(env, s, slot(17));
    await makeDead(env.connIds.get(s)!);
    env.fake.failAlways("delete", "unavailable");
    expect(ok(await cancelVisit(env.deps(), a.tenantId, dead))).toMatchObject({ status: "cancelled", stale: true });
    env.fake.clearFaults();
    nextDay();
  });

  it("every pass of the job gets a share of the run's budget: stuck bookings cannot starve moves and rechecks", async () => {
    quiesceOthers();
    // Four bookings that can never finish this run (their calendar is unreachable, not dead).
    const stuck = await env.newStaff(true);
    const unclear = await env.newStaff(true);
    const mover = await env.newStaff(true);
    for (let i = 0; i < 4; i += 1) {
      const h = await hold(env, stuck, slot(12 + i));
      const token = (await claimVisit(db, a.tenantId, h.id))!;
      await db.rpc("appointment_begin_external_service", { p_tenant_id: a.tenantId, p_id: h.id, p_token: token });
      await releaseVisit(db, a.tenantId, h.id, token);
    }
    env.fr.setUnavailable(env.connIds.get(stuck)!, true);
    // A visit that needs checking (its event is there), and a move still waiting.
    const hu = await hold(env, unclear, slot());
    env.fake.failNext("create", "unknown_after_apply").failNext("get", "unknown_before_apply");
    expect(await confirmVisit(env.deps(), a.tenantId, hu.id)).toMatchObject({ ok: false, status: "reconciliation_required" });
    const mid = await booked(env, mover, slot(15));
    env.fake.failNext("patch", "rate_limited");
    expect(await moveVisit(env.deps(), { tenantId: a.tenantId, id: mid, startsAt: slot(17) })).toMatchObject({ ok: false });
    // maxVisits 3: the old order spent all three on the stuck bookings.
    const r = await env.job(later(), { maxVisits: 3 });
    expect((await row(hu.id)).status).toBe("confirmed");
    expect((await row(mid)).pending_change).toBeNull();
    expect(r.resumedMoves).toBeGreaterThanOrEqual(1);
    expect(r.healed).toBeGreaterThanOrEqual(1);
    env.fr.setUnavailable(env.connIds.get(stuck)!, false);
    await env.job(later());
    nextDay();
  });
});

// ================================================================ J3: unavailable_since is wired fully

describe("J3: unavailability is recorded for every reason, cleared by a success, and 'dead' needs 30 minutes AND three attempts", () => {
  const env = makeEnv();
  const config: GoogleConfig = { clientId: "client.example", clientSecret: "SYNTHETIC-client-secret", encryptionKey: randomBytes(32).toString("base64") };

  it("missing configuration is a reason too: the resolver records it, once per attempt, and the clock starts at the first", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    const resolver = googleResolver(db, null); // Google is not set up here
    expect(await resolver.forStaff(a.tenantId, s)).toEqual({ kind: "unavailable", connectionId: conn });
    const first = await availability(conn);
    expect(first.unavailable_since).not.toBeNull();
    expect(first.unavailable_count).toBe(1);
    expect(await resolver.forConnection(a.tenantId, conn)).toEqual({ kind: "unavailable", connectionId: conn });
    const second = await availability(conn);
    expect(second.unavailable_count).toBe(2);
    expect(second.unavailable_since).toBe(first.unavailable_since); // continuous: the clock is not restarted
  });

  it("a connection in `error` and an unreadable id are recorded as well", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    await db.rpc("calendar_connection_set_status_service", { p_tenant_id: a.tenantId, p_connection_id: conn, p_status: "error", p_error_code: "refresh_failed" });
    expect(await googleResolver(db, config).forConnection(a.tenantId, conn)).toEqual({ kind: "unavailable", connectionId: conn });
    expect((await availability(conn)).unavailable_count).toBe(1);
  });

  it("every successful provider call clears it: one passing error never marks a working connection dead", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    const fake = new FakeCalendar();
    const resolver = googleResolver(db, config, { provider: () => fake });
    await makeDead(conn, 2); // unreachable for 31 minutes, two failed attempts
    const lookup = await resolver.forStaff(a.tenantId, s);
    expect(lookup.kind).toBe("ready");
    if (lookup.kind !== "ready") return;
    expect((await availability(conn)).unavailable_since).not.toBeNull();
    const busy = await lookup.handle.provider.freeBusy(lookup.handle.calendarId, { from: slot(), to: slot(18) }, "UTC");
    expect(busy.kind).toBe("ok");
    expect(await availability(conn)).toMatchObject({ unavailable_since: null, unavailable_count: 0 });
  });

  it("a refresh the token endpoint refuses is a failed attempt every time (not once per ten minutes)", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    // A real token row so the refresh path runs: encrypted under this connection.
    const { storeConnection } = await import("@/integrations/google/tokens");
    const stored = await storeConnection(db, config, {
      tenantId: a.tenantId,
      staffId: s,
      providerCalendarId: `cal-${s}`,
      accountEmail: null,
      tokens: { accessToken: "SYNTHETIC-access", refreshToken: "SYNTHETIC-refresh", expiresAt: Date.now() - 10_000, scope: "s" },
    });
    if (!stored.ok) throw new Error("store failed");
    const f = vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "Content-Type": "application/json" } }));
    const src = createTokenSource(db, config, a.tenantId, { id: stored.connectionId }, { fetch: f as unknown as typeof fetch });
    expect(await src.get()).toEqual({ ok: false, kind: "unavailable" });
    expect(await src.get()).toEqual({ ok: false, kind: "unavailable" });
    expect((await availability(stored.connectionId)).unavailable_count).toBe(2);
    expect(conn).toBeTruthy();
  });

  it("dead needs BOTH 30 minutes and three failed attempts", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    const id = await booked(env, s, slot(15));
    env.fr.setUnavailable(conn, true);
    // 31 minutes but only two attempts: not dead, the cancel is refused.
    await makeDead(conn, 2);
    expect(await cancelVisit(env.deps(), a.tenantId, id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "confirmed" });
    // Three attempts but only a minute: not dead either.
    await db.from("calendar_connections").update({ unavailable_since: new Date(Date.now() - 60_000).toISOString(), unavailable_count: 5 }).eq("id", conn);
    expect(await cancelVisit(env.deps(), a.tenantId, id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "confirmed" });
    // Both: dead, the visit is cancelled in our calendar and flagged.
    await makeDead(conn, 3);
    expect(ok(await cancelVisit(env.deps(), a.tenantId, id))).toMatchObject({ status: "cancelled", stale: true });
    nextDay();
  });
});

// ================================================================ J6: cancel uses the facts read AFTER the claim

describe("J6: cancel reloads the visit once it holds the claim", () => {
  const env = makeEnv();

  /** The service client, with something that happens at the very moment the claim is asked for (a concurrent writer). */
  function beforeClaim(hook: () => Promise<void>): Deps {
    let pending: (() => Promise<void>) | null = hook;
    const service = new Proxy(db, {
      get(target, prop) {
        if (prop === "rpc") {
          return async (fn: string, args?: Record<string, unknown>) => {
            if (fn === "appointment_claim_settle_service" && pending) {
              const run = pending;
              pending = null;
              await run();
            }
            return target.rpc(fn, args);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    return { ...env.deps(), service };
  }

  it("a move to another person lands between the first read and the claim: the NEW event is deleted, nothing is left behind", async () => {
    const s1 = await env.newStaff(true);
    const s2 = await env.newStaff(true);
    const when = slot(15);
    const id = await booked(env, s1, when);
    const deps = beforeClaim(async () => {
      ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: when, staffId: s2 }));
    });
    const r = await cancelVisit(deps, a.tenantId, id);
    expect(ok(r).status).toBe("cancelled");
    // Neither calendar still holds an event of this visit (the stale read would have deleted the old, already gone, one).
    expect(env.fake.eventsWithPrefix(id.replaceAll("-", ""))).toEqual([]);
    nextDay();
  });

  it("a move that is still waiting appears between the read and the claim: the cancel does not delete under a pending move", async () => {
    const s1 = await env.newStaff(true);
    const id = await booked(env, s1, slot(15));
    const deps = beforeClaim(async () => {
      env.fake.failNext("patch", "rate_limited");
      expect(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: slot(17) })).toMatchObject({ ok: false });
    });
    const r = await cancelVisit(deps, a.tenantId, id);
    // A move waiting for the outside calendar is settled first: the cancel is refused and the event is NOT touched
    // (the stale read would have deleted it and then been refused by the database: a visit with no event).
    expect(r).toMatchObject({ ok: false, code: "change_pending", status: "confirmed" });
    expect(env.fake.event(env.calOf(s1), eventIdFor(id))).toBeDefined();
    nextDay();
  });
});

// ================================================================ J7: a visit sent for checking during a move records the NEW event

describe("J7: the new event is recorded when a move is sent for checking, so Keep cannot orphan it", () => {
  const env = makeEnv();

  async function movedToUnclear(withOldEvent: boolean) {
    const s1 = await env.newStaff(withOldEvent);
    const s2 = await env.newStaff(true);
    const id = withOldEvent ? await booked(env, s1, slot(15)) : (await hold(env, s1, slot(15))).id;
    if (!withOldEvent) ok(await confirmVisit(env.deps(), a.tenantId, id));
    env.fake.failNext("create", "unknown_after_apply").failNext("get", "unknown_before_apply");
    const m = await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: slot(17), staffId: s2 });
    expect(m).toMatchObject({ ok: false, status: "reconciliation_required" });
    return { id, s1, s2 };
  }

  it("a move to a person with a calendar: the row points at the new event (connection, calendar, id and sequence)", async () => {
    const { id, s2 } = await movedToUnclear(true);
    const r = await row(id);
    expect(r.external_connection_id).toBe(env.connIds.get(s2));
    expect(r.external_event_id).toBe(eventIdFor(id, r.external_seq));
    expect(r.external_seq).toBeGreaterThanOrEqual(1);
    expect(r.external_event_id).not.toBe(eventIdFor(id, 0));
    expect(r.external_stale).toBe(true); // the old event may still be on the old calendar
    // The owner keeps the visit: the new event is the one the visit points at, nothing is orphaned.
    expect(ok(await resolveVisit(env.deps(), a.tenantId, id, "keep")).status).toBe("confirmed");
    const kept = await row(id);
    expect(env.fake.event(env.calOf(s2), kept.external_event_id!)).toBeDefined();
    nextDay();
  });

  it("a first calendar for a visit that had none: the row records the new event too", async () => {
    const { id, s2 } = await movedToUnclear(false);
    const r = await row(id);
    expect(r.external_connection_id).toBe(env.connIds.get(s2));
    expect(r.external_event_id).toBe(eventIdFor(id, r.external_seq));
    expect(ok(await resolveVisit(env.deps(), a.tenantId, id, "keep")).status).toBe("confirmed");
    expect(env.fake.event(env.calOf(s2), (await row(id)).external_event_id!)).toBeDefined();
    nextDay();
  });
});

// ================================================================ J5: a reconnect is a NEW connection; nothing is silently re-pointed

describe("J5: reconnecting creates a new connection and never silently re-points old visits", () => {
  const env = makeEnv();
  const status = async (id: string) => (await availability(id)).status;
  const audits = async (action: string, entityId: string) =>
    ((await db.from("audit_log").select("id").eq("tenant_id", a.tenantId).eq("action", action).eq("resource_id", entityId)).data ?? []).length;

  it("every reconnect makes a new row; the old one is `replaced`, its tokens are gone, its open visits are stale", async () => {
    const s = await env.newStaff(true);
    const old = env.connIds.get(s)!;
    const id = await booked(env, s, slot(15));
    expect((await row(id)).external_stale).toBe(false);
    const fresh = await env.connect(s);
    expect(fresh).not.toBe(old);
    expect(await status(old)).toBe("replaced");
    expect(await status(fresh)).toBe("connected");
    const r = await row(id);
    expect(r.external_connection_id).toBe(old); // not re-pointed
    expect(r.external_stale).toBe(true);
    const tokens = await db.from("calendar_tokens").select("connection_id").eq("connection_id", old);
    expect(tokens.data).toEqual([]);
    // One live connection per person, and an id is never reused.
    const again = await db.rpc("calendar_connection_save_service", {
      p_tenant_id: a.tenantId, p_staff_id: s, p_connection_id: old, p_provider_calendar_id: "x", p_account_email: null,
      p_ciphertext: "x", p_iv: "x", p_auth_tag: "x", p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(again.data).toMatchObject({ error: "invalid" });
    expect(await status(old)).toBe("replaced");
    nextDay();
  });

  it("a cancel after a reconnect to ANOTHER calendar sends no delete: a 404 elsewhere is not proof; the event is left behind, flagged", async () => {
    const s = await env.newStaff(true);
    const id = await booked(env, s, slot(15));
    const cal = env.calOf(s);
    await env.connect(s, `other-${s}`);
    const deletes = env.fake.count("delete");
    const r = ok(await cancelVisit(env.deps(), a.tenantId, id));
    expect(r).toMatchObject({ status: "cancelled", stale: true });
    expect(env.fake.count("delete")).toBe(deletes);
    expect(env.fake.event(cal, eventIdFor(id))).toBeDefined(); // still on its own calendar, nobody claims it is gone
    nextDay();
  });

  it("a move after a reconnect never patches through the new handle's calendar id", async () => {
    const s = await env.newStaff(true);
    const id = await booked(env, s, slot(15));
    const cal = env.calOf(s);
    await env.connect(s, `other-${s}`);
    const m = ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: slot(17) }));
    expect(m.status).toBe("confirmed");
    expect(env.fake.calls.filter(([op, c]) => op === "patch" && (c === cal || c === `other-${s}`))).toEqual([]);
    expect(env.fake.event(cal, eventIdFor(id))?.startsAt).toBe(slot(15)); // the old event is untouched, out of date
    expect((await row(id)).external_stale).toBe(true);
    nextDay();
  });

  it("re-attach: same calendar, the visit's own event found with its times: the job points the visit at the new connection (audited)", async () => {
    const s = await env.newStaff(true);
    const id = await booked(env, s, slot(15));
    const fresh = await env.connect(s); // the same calendar id
    expect((await row(id)).external_stale).toBe(true);
    await env.job(later());
    const r = await row(id);
    expect(r.external_connection_id).toBe(fresh);
    expect(r.external_stale).toBe(false);
    expect(await audits("appointment.reattached", id)).toBe(1);
    await env.job(later());
    expect(await audits("appointment.reattached", id)).toBe(1);
    nextDay();
  });

  it("re-attach does not happen when the event is not found, has other times, or the calendar is another one: it stays stale for the owner", async () => {
    const s1 = await env.newStaff(true);
    const gone = await booked(env, s1, slot(15));
    env.fake.calendars.get(env.calOf(s1))!.delete(eventIdFor(gone));
    await env.connect(s1);
    const s2 = await env.newStaff(true);
    const other = await booked(env, s2, slot(15));
    env.fake.seed(env.calOf(s2), { ...env.fake.event(env.calOf(s2), eventIdFor(other))!, startsAt: slot(16), endsAt: slot(17) });
    await env.connect(s2);
    const s3 = await env.newStaff(true);
    const elsewhere = await booked(env, s3, slot(15));
    await env.connect(s3, `other-${s3}`);
    await env.job(later());
    for (const id of [gone, other, elsewhere]) {
      const r = await row(id);
      expect(r.external_stale).toBe(true);
      expect(r.external_connection_id).not.toBe(env.connIds.get(s1));
      expect(await audits("appointment.reattached", id)).toBe(0);
    }
    nextDay();
  });

  it("a 404 on delete counts only on the visit's own connection: a handle for somebody else's calendar proves nothing", async () => {
    const s1 = await env.newStaff(true);
    const s2 = await env.newStaff(true);
    const id = await booked(env, s1, slot(15));
    const current = env.fr.resolver;
    // A resolver that hands out the OTHER person's handle whatever connection is asked for.
    const wrong = { forStaff: current.forStaff, forConnection: (t: string) => current.forStaff(t, s2) };
    const deletes = env.fake.count("delete");
    const r = await cancelVisit({ ...env.deps(), resolve: wrong }, a.tenantId, id);
    expect(r).toMatchObject({ ok: false, code: "calendar_unavailable", status: "confirmed" });
    expect(env.fake.count("delete")).toBe(deletes);
    expect((await row(id)).status).toBe("confirmed");
    nextDay();
  });
});

// ================================================================ Missing tests: H5 (connection ids, never calendar id strings)

describe("H5: two people whose calendar id is the same string are still two calendars", () => {
  const env = makeEnv({ sameId: true });

  it("a move to the other person writes THEIR calendar and takes the event off the old one (the application compares connection ids)", async () => {
    const s1 = await env.newStaff(true);
    const s2 = await env.newStaff(true);
    expect(env.calOf(s1)).not.toBe(env.calOf(s2)); // the same "primary" string, two different calendars
    const id = await booked(env, s1, slot(15));
    expect(env.fake.event(env.calOf(s1), eventIdFor(id))).toBeDefined();
    ok(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: slot(17), staffId: s2 }));
    const r = await row(id);
    expect(r.external_connection_id).toBe(env.connIds.get(s2));
    expect(env.fake.event(env.calOf(s1), eventIdFor(id))).toBeUndefined(); // off the old person's calendar
    expect(env.fake.event(env.calOf(s2), eventIdFor(id, r.external_seq))?.startsAt).toBe(slot(17)); // on the new one, under a new id
    nextDay();
  });

  it("the database also compares connection ids: a move to a person whose calendar id string is the same still needs an outside write", async () => {
    const s1 = await env.newStaff(true);
    const s2 = await env.newStaff(true);
    const id = await booked(env, s1, slot(15));
    // The old person's connection is dead and the new person's is alive: the new person's calendar must get the event
    // (comparing the calendar id strings would call it "the same calendar" and settle for our calendar alone).
    await makeDead(env.connIds.get(s1)!);
    const m = await owner.client.rpc("appointment_move", {
      p_tenant_id: a.tenantId, p_id: id, p_starts_at: slot(17), p_staff_id: s2, p_expected_starts_at: null, p_expected_staff_id: null,
    });
    expect(m.error).toBeNull();
    expect(m.data).toMatchObject({ pending: true, stale: false });
    expect((await row(id)).pending_change).not.toBeNull();
    nextDay();
  });
});

// ================================================================ Missing tests: H9 (a stale hold must not keep the old slot from coming back)

describe("H9: reverting a move first sweeps THAT person's stale holds (no global sweep runs in these tests)", () => {
  const env = makeEnv();
  const slowEnv = makeEnv({ budgetMs: 120 });

  /** A hold that is past its time but has not been swept: it still occupies its slot in the database. */
  async function staleHoldAt(staffId: string, startsAt: string, e: Env = env) {
    const h = await hold(e, staffId, startsAt);
    ownerSql(`select set_config('app.appointment_write', 'on', true); update public.appointments set hold_expires_at = now() - interval '1 minute' where id = '${h.id}'`);
    expect((await row(h.id)).status).toBe("held");
    return h.id;
  }

  it("a refused move is undone although an expired, unswept hold sits on the old slot", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const id = await booked(env, s, from);
    env.fake.failNext("patch", "rate_limited");
    expect(await moveVisit(env.deps(), { tenantId: a.tenantId, id, startsAt: slot(17) })).toMatchObject({ ok: false });
    const stale = await staleHoldAt(s, from);
    env.fake.failNext("patch", "failed");
    const r = await resumeChange(env.deps(), a.tenantId, id);
    expect(r).toMatchObject({ ok: false, status: "confirmed" });
    const back = await row(id);
    expect(iso(back.starts_at)).toBe(from);
    expect(back.pending_change).toBeNull();
    expect((await row(stale)).status).toBe("expired");
    nextDay();
  });

  it("a move undone after the wait (the check) sweeps too", async () => {
    const s = await slowEnv.newStaff(true);
    const from = slot(15);
    const id = await booked(slowEnv, s, from);
    slowEnv.fake.slowNext("patch", 400);
    expect(await moveVisit(slowEnv.deps(), { tenantId: a.tenantId, id, startsAt: slot(17) })).toMatchObject({ ok: false, status: "reconciliation_required" });
    await sleep(550);
    const stale = await staleHoldAt(s, from, slowEnv);
    recheckNow(id);
    const r = await withClaim(slowEnv.deps(), a.tenantId, id, (token) => settleUnclear(slowEnv.deps(), a.tenantId, id, token));
    expect(r).toMatchObject({ ok: true, status: "confirmed" });
    expect(iso((await row(id)).starts_at)).toBe(from);
    expect((await row(stale)).status).toBe("expired");
    nextDay();
  });
});

// ================================================================ Missing test: H10 (tokens are bound to their own connection, also on reconnect)

describe("H10: a reconnect encrypts the new tokens for the NEW connection id", () => {
  const config: GoogleConfig = { clientId: "client.example", clientSecret: "SYNTHETIC-client-secret", encryptionKey: randomBytes(32).toString("base64") };
  const tokens = (access: string) => ({ accessToken: access, refreshToken: `${access}-refresh`, expiresAt: Date.now() + 3600_000, scope: "s" });

  it("the second connect gets its own id; its tokens read under that id and the first connection's tokens are gone", async () => {
    const { storeConnection } = await import("@/integrations/google/tokens");
    const env = makeEnv();
    const s = await env.newStaff(false);
    const input = { tenantId: a.tenantId, staffId: s, providerCalendarId: `cal-${s}`, accountEmail: null };
    const first = await storeConnection(db, config, { ...input, tokens: tokens("SYNTHETIC-first") });
    const second = await storeConnection(db, config, { ...input, tokens: tokens("SYNTHETIC-second") });
    if (!first.ok || !second.ok) throw new Error("store failed");
    expect(second.connectionId).not.toBe(first.connectionId);
    expect(await createTokenSource(db, config, a.tenantId, { id: second.connectionId }).get()).toEqual({ ok: true, accessToken: "SYNTHETIC-second" });
    // The replaced connection has no tokens any more and cannot be read.
    expect((await db.from("calendar_tokens").select("connection_id").eq("connection_id", first.connectionId)).data).toEqual([]);
    expect(await createTokenSource(db, config, a.tenantId, { id: first.connectionId }).get()).toMatchObject({ ok: false });
  });
});

// ================================================================ Missing tests: H11 (the table check itself, reached directly)

describe("H11: the business_hours table refuses bad hours whoever writes them", () => {
  function refused(sql: string): string {
    try {
      ownerSql(sql);
    } catch (e) {
      return String((e as { stderr?: unknown }).stderr ?? e);
    }
    return "";
  }
  const insert = (opens: string, closes: string, weekday = 0) =>
    `update public.business_hours set opens = '${opens}', closes = '${closes}' where tenant_id = '${a.tenantId}' and weekday = ${weekday}`;

  it("closing after 23:59 is refused by the table check (the function and the application are not in the way)", () => {
    expect(refused(insert("09:00", "23:59:30"))).toMatch(/violates check constraint/);
    expect(refused(insert("09:00", "24:00"))).toMatch(/violates check constraint/);
  });

  it("closing at or before opening (an overnight day) is refused by the table check", () => {
    expect(refused(insert("22:00", "02:00"))).toMatch(/violates check constraint/);
    expect(refused(insert("09:00", "09:00"))).toMatch(/violates check constraint/);
  });

  it("good hours go in, up to 23:59", () => {
    const was = ownerSql(`select opens || '|' || closes from public.business_hours where tenant_id = '${a.tenantId}' and weekday = 6`).split("|");
    expect(refused(insert("09:00", "23:59", 6))).toBe("");
    expect(refused(insert(was[0]!, was[1]!, 6))).toBe("");
  });
});
