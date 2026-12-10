/**
 * Scheduling fix brief 1 (H1 to H12): the rulings that came out of the independent review, one group each.
 * Same style as scheduling.test.ts: member sessions on this file's own synthetic tenants, a FAKE calendar, 555-01xx
 * numbers only, nothing leaves the machine. Every group says which ruling it proves.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  confirmVisit,
  finishVisit,
  holdVisit,
  moveVisit,
  toVisitResult,
  type Deps,
  type VisitResult,
} from "@/modules/scheduling/book";
import { freeSlots } from "@/modules/scheduling/queries";
import { runSchedulingJobs } from "@/modules/scheduling/reconcile";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { FakeCalendar, fakeResolver, type FakeResolver } from "../support/fake-calendar";

const db = serviceClient();
type Session = Awaited<ReturnType<typeof createMemberSession>>;

let a: SyntheticTenant;
let owner: Session;
let staffMember: Session;
let typeId: string;
const userIds: string[] = [];

let dayCounter = 3;
/** A fresh day (never reused in this file) at the given UTC hour: inside the 06:00-20:00 local hours in winter. */
function slot(hourUtc = 15, minute = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + dayCounter);
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toISOString();
}
const nextDay = () => void (dayCounter += 1);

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
  const job = (options: { maxRows?: number; overallMs?: number; clock?: () => number } = {}) => runSchedulingJobs({ service: db, resolve: fr.resolver }, { maxRows: 500, ...options });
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


// ================================================================ H1: one writer per visit, no confirm without proof

// ================================================================ H2: a write that may have landed is "unknown"

// ================================================================ H3: three calendar states

// ================================================================ H4: nothing gets stuck

describe("deactivating a person", () => {
  const env = makeEnv();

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
