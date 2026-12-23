/**
 * Scheduling (S2 P1): the booking engine against the local Supabase stack with a FAKE calendar.
 * Member sessions on this file's own synthetic tenants (L-008); 555-01xx numbers only; nothing leaves the machine.
 * Each test books its own day and its own people, so tests never share a slot.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cancelVisit,
  confirmVisit,
  finishVisit,
  holdVisit,
  moveVisit,
  toVisitResult,
  type Deps,
  type VisitResult,
} from "@/modules/scheduling/book";
import { freeSlots, listAppointments, listOpenItems, loadSetup } from "@/modules/scheduling/queries";
import { runSchedulingJobs } from "@/modules/scheduling/reconcile";
import { createTokenSource, disconnectConnection, storeConnection, type GoogleConfig } from "@/integrations/google/tokens";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { FakeCalendar, fakeResolver } from "../support/fake-calendar";

const db = serviceClient();
type Session = Awaited<ReturnType<typeof createMemberSession>>;

let a: SyntheticTenant;
let b: SyntheticTenant;
let owner: Session;
let staffMember: Session;
let ownerB: Session;
let typeId: string;
const userIds: string[] = [];

const fake = new FakeCalendar();
const fr = fakeResolver(fake);
const resolver = fr.resolver;
const deps = (user: SupabaseClient = owner.client): Deps => ({ user, service: db, resolve: resolver });
/** Every connection id by person, so tests can name the connection a visit should be on. */
const connIds = new Map<string, string>();
/** The job with a generous row budget: earlier tests in this file leave visits that wait for a person. */
const job = (options: { maxRows?: number } = {}) => runSchedulingJobs({ service: db, resolve: resolver }, { maxRows: 500, ...options });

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
  a = await createTenant(db, "sched-a");
  b = await createTenant(db, "sched-b");
  await db.from("tenants").update({ timezone: "America/New_York" }).in("id", [a.tenantId, b.tenantId]);
  owner = await createMemberSession(db, a.tenantId, "owner");
  staffMember = await createMemberSession(db, a.tenantId, "staff");
  ownerB = await createMemberSession(db, b.tenantId, "owner");
  userIds.push(owner.userId, staffMember.userId, ownerB.userId);

  const hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "06:00", closes: "20:00" }));
  for (const [client, t] of [
    [owner.client, a.tenantId],
    [ownerB.client, b.tenantId],
  ] as const) {
    const r = await client.rpc("business_hours_set", { p_tenant_id: t, p_hours: hours });
    expect(r.error).toBeNull();
  }
  const t = await owner.client.rpc("appointment_type_save", {
    p_tenant_id: a.tenantId,
    p_type_id: null,
    p_name: "Estimate",
    p_duration_minutes: 60,
    p_buffer_before_minutes: 0,
    p_buffer_after_minutes: 0,
    p_min_lead_minutes: 0,
    p_horizon_days: 90,
  });
  expect(t.error).toBeNull();
  typeId = (t.data as { id: string }).id;
});

afterAll(async () => {
  await deleteTenant(db, a.tenantId);
  await deleteTenant(db, b.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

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
  const calendarId = `cal-${staffId}`;
  const connectionId = randomUUID();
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
  return calendarId;
}

async function row(id: string) {
  const { data, error } = await db.from("appointments").select("*").eq("id", id).single();
  expect(error).toBeNull();
  return data as Record<string, unknown>;
}

function ok(r: VisitResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.code} ${r.status ?? ""}`);
  return r;
}

async function hold(staffId: string, startsAt: string, key?: string) {
  return ok(await holdVisit(deps(), { tenantId: a.tenantId, staffId, appointmentTypeId: typeId, startsAt, idempotencyKey: key }));
}


describe("no calendar connected", () => {
  it("hold then confirm: confirmed, with no outside call at all", async () => {
    const s = await newStaff(false);
    const before = fake.calls.length;
    const h = await hold(s, slot());
    expect(h.status).toBe("held");
    const c = ok(await confirmVisit(deps(), a.tenantId, h.id));
    expect(c.status).toBe("confirmed");
    expect(fake.calls.length).toBe(before);
    nextDay();
  });

  it("the same idempotency key returns the same visit, flagged as a replay", async () => {
    const s = await newStaff(false);
    const key = `key-${randomBytes(6).toString("hex")}`;
    const first = await hold(s, slot(), key);
    const again = await hold(s, slot(), key);
    expect(again.id).toBe(first.id);
    expect(again.replayed).toBe(true);
    expect(first.replayed).toBe(false);
    nextDay();
  });

  it("an overlapping hold is refused with slot_taken, a touching one is fine", async () => {
    const s = await newStaff(false);
    await hold(s, slot(15, 0));
    expect(await holdVisit(deps(), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt: slot(15, 30) })).toEqual({ ok: false, code: "slot_taken" });
    expect((await hold(s, slot(16, 0))).status).toBe("held");
    nextDay();
  });
});

describe("the overlap protection holds under a race", () => {
  // Three separate rounds: a race that passes once can still be luck.
  for (const round of [1, 2, 3]) {
    it(`20 parallel holds on one slot: exactly one wins (round ${round})`, async () => {
      const s = await newStaff(false);
      const startsAt = slot();
      const results = await Promise.all(
        Array.from({ length: 20 }, () => holdVisit(deps(), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt })),
      );
      expect(JSON.stringify(results.filter((r) => !(r.ok || r.code === "slot_taken")))).toBe("[]");
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.code === "slot_taken")).toHaveLength(19);
      const { count } = await db.from("appointments").select("id", { count: "exact", head: true }).eq("staff_id", s).in("status", ["held", "confirmed"]);
      expect(count).toBe(1);
      nextDay();
    });
  }

  it("20 parallel holds split over two people: exactly one winner per person", async () => {
    const [s1, s2] = [await newStaff(false), await newStaff(false)];
    const startsAt = slot();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => holdVisit(deps(), { tenantId: a.tenantId, staffId: i % 2 ? s1 : s2, appointmentTypeId: typeId, startsAt })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.code === "slot_taken")).toBe(true);
    nextDay();
  });

  it("the same idempotency key sent 10 times in parallel makes one visit", async () => {
    const s = await newStaff(false);
    const startsAt = slot();
    const key = `par-${randomBytes(6).toString("hex")}`;
    const results = await Promise.all(
      Array.from({ length: 10 }, () => holdVisit(deps(), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt, idempotencyKey: key })),
    );
    const ids = new Set(results.map((r) => (r.ok ? r.id : "failed")));
    expect(ids.size).toBe(1);
    expect(results.every((r) => r.ok)).toBe(true);
    nextDay();
  });

  // L-017: parallel rounds, because a wrong lock order only shows up when two writers meet.
  for (const round of [1, 2, 3, 4, 5]) {
    it(`mixed writers on one visit never deadlock or leave a broken state (round ${round})`, async () => {
      const s = await newStaff(false);
      const when = slot();
      const v = await hold(s, when);
      const other = slot(18, 0);
      const results = await Promise.all([
        confirmVisit(deps(), a.tenantId, v.id),
        cancelVisit(deps(), a.tenantId, v.id, null),
        moveVisit(deps(), { tenantId: a.tenantId, id: v.id, startsAt: other }),
        holdVisit(deps(), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt: when, idempotencyKey: `x-${randomBytes(6).toString("hex")}` }),
        moveVisit(deps(), { tenantId: a.tenantId, id: v.id, startsAt: other }),
      ]);
      for (const r of results) if (!r.ok) expect(["slot_taken", "invalid_state", "not_found", "hold_expired"]).toContain(r.code);
      const { data } = await db
        .from("appointments")
        .select("id, block_start, block_end")
        .eq("staff_id", s)
        .in("status", ["held", "pending_external", "confirmed", "reconciliation_required"]);
      const live = data ?? [];
      for (const x of live)
        for (const y of live)
          if (x.id !== y.id) expect(Date.parse(x.block_start) < Date.parse(y.block_end) && Date.parse(y.block_start) < Date.parse(x.block_end)).toBe(false);
      expect(["held", "confirmed", "cancelled"]).toContain((await row(v.id)).status);
      nextDay();
    });
  }

  it("two visits swapping places at once: no deadlock, losers are slot_taken", async () => {
    for (let i = 0; i < 3; i += 1) {
      const s = await newStaff(false);
      const t1 = slot(15, 0);
      const t2 = slot(17, 0);
      const v1 = await hold(s, t1);
      const v2 = await hold(s, t2);
      const [r1, r2] = await Promise.all([
        moveVisit(deps(), { tenantId: a.tenantId, id: v1.id, startsAt: t2 }),
        moveVisit(deps(), { tenantId: a.tenantId, id: v2.id, startsAt: t1 }),
      ]);
      for (const r of [r1, r2]) if (!r.ok) expect(r.code).toBe("slot_taken");
      nextDay();
    }
  });
});

describe("tenant isolation and what members can see", () => {
  it("a member of another workspace sees no visit and cannot hold, confirm, move or finish ours", async () => {
    const s = await newStaff(false);
    const h = await hold(s, slot());
    const range = { from: new Date(Date.now() - 86400_000).toISOString(), to: new Date(Date.now() + 90 * 86400_000).toISOString() };
    expect((await listAppointments(ownerB.client, b.tenantId, range)).items).toHaveLength(0);
    expect((await listAppointments(ownerB.client, a.tenantId, range)).items).toHaveLength(0); // row-level security, not the filter
    expect((await holdVisit(deps(ownerB.client), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt: slot(19) })).ok).toBe(false);
    expect(await confirmVisit(deps(ownerB.client), a.tenantId, h.id)).toMatchObject({ ok: false, code: "not_found" });
    expect(await moveVisit(deps(ownerB.client), { tenantId: a.tenantId, id: h.id, startsAt: slot(19) })).toMatchObject({ ok: false, code: "not_found" });
    expect(await finishVisit(deps(ownerB.client), a.tenantId, h.id, "completed")).toMatchObject({ ok: false, code: "not_found" });
    expect((await row(h.id)).status).toBe("held");
    nextDay();
  });

  it("members cannot read the token table or call the service functions", async () => {
    const s = await newStaff(false);
    await connect(s);
    const direct = await owner.client.from("calendar_tokens").select("*");
    expect(direct.error).not.toBeNull();
    expect(direct.data ?? []).toHaveLength(0);
    const fn = await owner.client.rpc("calendar_connection_set_status_service", { p_tenant_id: a.tenantId, p_connection_id: randomUUID(), p_status: "revoked", p_error_code: null });
    expect(fn.error).not.toBeNull();
    const connections = await owner.client.from("calendar_connections").select("*").eq("tenant_id", a.tenantId).limit(1);
    expect(Object.keys((connections.data ?? [])[0] ?? {}).join(",")).not.toMatch(/token|cipher|secret/);
    nextDay();
  });

  it("a plain staff member books visits but cannot change settings", async () => {
    const s = await newStaff(false);
    const h = ok(await holdVisit(deps(staffMember.client), { tenantId: a.tenantId, staffId: s, appointmentTypeId: typeId, startsAt: slot() }));
    expect(h.status).toBe("held");
    const r = await staffMember.client.rpc("staff_save", { p_tenant_id: a.tenantId, p_staff_id: null, p_name: "Nope", p_role_label: null, p_color: "blue", p_user_id: null });
    expect(r.error?.code === "42501" || (r.data as { error?: string } | null)?.error !== undefined).toBe(true);
    nextDay();
  });
});

describe("what the engine reports", () => {
  it("every result carries the actual status; an unknown shape is a plain failure", () => {
    expect(toVisitResult({ data: { id: "x", status: "confirmed" }, error: null })).toMatchObject({ ok: true, status: "confirmed" });
    expect(toVisitResult({ data: { id: "x" }, error: null })).toEqual({ ok: false, code: "failed" });
    expect(toVisitResult({ data: { error: "made_up" }, error: null })).toEqual({ ok: false, code: "failed" });
    expect(toVisitResult({ data: null, error: { code: "42501" } })).toEqual({ ok: false, code: "forbidden" });
  });

  it("free times leave out visits and outside busy time, and do not count a visit's own event against itself", async () => {
    const s = await newStaff(true);
    const from = slot(15);
    const dayStart = new Date(Date.parse(from) - 12 * 3600_000).toISOString();
    const dayEnd = new Date(Date.parse(from) + 12 * 3600_000).toISOString();
    const id = (await hold(s, from)).id;
    await confirmVisit(deps(), a.tenantId, id);
    fake.busy.set(`cal-${s}`, [{ start: slot(17), end: new Date(Date.parse(slot(17)) + 3600_000).toISOString() }]);
    const report = await freeSlots(owner.client, resolver, a.tenantId, { appointmentTypeId: typeId, from: dayStart, to: dayEnd, staffId: s, applyLeadTime: false });
    expect(report.externalUnavailable).toBe(false);
    const list = report.slots[s]!;
    expect(list).not.toContain(from); // our own visit
    expect(list).not.toContain(slot(17)); // outside busy time
    expect(list).toContain(slot(18)); // free
    nextDay();
  });

  it("the free times and the database agree on who can do a visit type", async () => {
    async function newType(name: string): Promise<string> {
      const r = await owner.client.rpc("appointment_type_save", {
        p_tenant_id: a.tenantId,
        p_type_id: null,
        p_name: name,
        p_duration_minutes: 60,
        p_buffer_before_minutes: 0,
        p_buffer_after_minutes: 0,
        p_min_lead_minutes: 0,
        p_horizon_days: 90,
      });
      expect(r.error).toBeNull();
      return (r.data as { id: string }).id;
    }
    const [typeA, typeB, typeC] = [await newType("Tick A"), await newType("Tick B"), await newType("Tick C")];
    const [none, forA, forC] = [await newStaff(false), await newStaff(false), await newStaff(false)];
    for (const [staffId, ticked] of [[forA, typeA], [forC, typeC]] as const) {
      const r = await owner.client.rpc("staff_types_set", { p_tenant_id: a.tenantId, p_staff_id: staffId, p_type_ids: [ticked] });
      expect(r.data).toHaveProperty("previous_type_ids");
    }
    const base = Date.parse(slot(15)); // read the clock once: midnight UTC must not move the day mid-test
    const at = (hour: number) => new Date(base + (hour - 15) * 3600_000).toISOString();
    const dayStart = at(3);
    const dayEnd = at(27);

    for (const [staffId, appointmentTypeId, hour, can] of [
      [none, typeA, 14, true], // nothing ticked, though another person is ticked for A
      [forA, typeA, 15, true],
      [forC, typeA, 16, false], // ticked for another type only
      [forA, typeB, 17, false], // the same, and nobody is ticked for B
      [none, typeB, 18, true],
    ] as const) {
      const startsAt = at(hour);
      const report = await freeSlots(owner.client, resolver, a.tenantId, { appointmentTypeId, from: dayStart, to: dayEnd, staffId, applyLeadTime: false });
      const held = await holdVisit(deps(), { tenantId: a.tenantId, staffId, appointmentTypeId, startsAt });
      expect([hour, (report.slots[staffId] ?? []).includes(startsAt), held.ok || held.code]).toEqual([hour, can, can || "staff_unavailable"]);
    }
    nextDay();
  });

  it("open items lists tentative visits; setup loads", async () => {
    const s = await newStaff(false);
    const h = await hold(s, slot());
    const items = await listOpenItems(owner.client, a.tenantId, 500);
    expect(items.map((i) => i.id)).toContain(h.id);
    expect(await loadSetup(owner.client, a.tenantId)).toMatchObject({ staff: expect.any(Array), types: expect.any(Array) });
    nextDay();
  });

  it("the job's expiry sweep runs cleanly and leaves a live hold alone (real expiry is proven in the pgTAP file)", async () => {
    const s = await newStaff(false);
    const h = await hold(s, slot());
    const r = await job();
    expect(r.errors).toBe(0);
    expect(r.skipped).toBe(false);
    expect(r.expiredHolds).toBeGreaterThanOrEqual(0);
    expect(r.remainingHolds).toBeGreaterThanOrEqual(0);
    expect((await row(h.id)).status).toBe("held");
    nextDay();
  });
});

describe("calendar tokens", () => {
  const config: GoogleConfig = { clientId: "client.example", clientSecret: "SYNTHETIC-client-secret", encryptionKey: randomBytes(32).toString("base64") };
  const jsonRes = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  async function stored(access: string, refresh: string, expiresInSeconds: number) {
    const s = await newStaff(false);
    const r = await storeConnection(db, config, {
      tenantId: a.tenantId,
      staffId: s,
      providerCalendarId: `cal-${s}`,
      accountEmail: null,
      tokens: { accessToken: access, refreshToken: refresh, expiresAt: Date.now() + expiresInSeconds * 1000, scope: "s" },
    });
    if (!r.ok) throw new Error("store failed");
    return { staffId: s, connectionId: r.connectionId };
  }

  it("stores only ciphertext, and the plaintext token is nowhere in the database", async () => {
    const { connectionId } = await stored("SYNTHETIC-access-AAA", "SYNTHETIC-refresh-RRR", 3600);
    const { data } = await db.from("calendar_tokens").select("*").eq("connection_id", connectionId).single();
    expect(JSON.stringify(data)).not.toMatch(/SYNTHETIC-(access|refresh)/);
    const audit = await db.from("audit_log").select("metadata").eq("tenant_id", a.tenantId);
    expect(JSON.stringify(audit.data)).not.toMatch(/SYNTHETIC-(access|refresh)/);
  });

  it("hands out the stored access token while it is fresh, without calling Google", async () => {
    const { connectionId } = await stored("SYNTHETIC-access-1", "SYNTHETIC-refresh-1", 3600);
    const f = vi.fn();
    const src = createTokenSource(db, config, a.tenantId, { id: connectionId }, { fetch: f as unknown as typeof fetch });
    expect(await src.get()).toEqual({ ok: true, accessToken: "SYNTHETIC-access-1" });
    expect(f).not.toHaveBeenCalled();
  });

  it("refreshes an expired token, stores the new one encrypted, and keeps the refresh token", async () => {
    const { connectionId } = await stored("SYNTHETIC-access-old", "SYNTHETIC-refresh-2", -10);
    const f = vi.fn(async () => jsonRes(200, { access_token: "SYNTHETIC-access-new", expires_in: 3600, scope: "s", token_type: "Bearer" }));
    const src = createTokenSource(db, config, a.tenantId, { id: connectionId }, { fetch: f as unknown as typeof fetch });
    expect(await src.get()).toEqual({ ok: true, accessToken: "SYNTHETIC-access-new" });
    expect(f).toHaveBeenCalledTimes(1);
    const again = createTokenSource(db, config, a.tenantId, { id: connectionId }, { fetch: f as unknown as typeof fetch });
    expect(await again.get()).toEqual({ ok: true, accessToken: "SYNTHETIC-access-new" });
    expect(f).toHaveBeenCalledTimes(1); // the rotated token was stored
    const { data } = await db.from("calendar_tokens").select("*").eq("connection_id", connectionId).single();
    expect(JSON.stringify(data)).not.toContain("SYNTHETIC");
  });

  it("H12: a refresh the endpoint refuses is `unavailable`, counted once per ten minutes; the third strike makes the connection `error`", async () => {
    const { connectionId } = await stored("SYNTHETIC-access-old", "SYNTHETIC-refresh-3", -10);
    const f = vi.fn(async () => jsonRes(400, { error: "invalid_grant" }));
    const src = createTokenSource(db, config, a.tenantId, { id: connectionId }, { fetch: f as unknown as typeof fetch });
    const state = async () => (await db.from("calendar_connections").select("status, refresh_failures, unavailable_since").eq("id", connectionId).single()).data!;
    const backdate = (minutes: number) =>
      db.from("calendar_connections").update({ last_refresh_failed_at: new Date(Date.now() - minutes * 60_000).toISOString() }).eq("id", connectionId);

    expect(await src.get()).toEqual({ ok: false, kind: "unavailable" });
    expect(await state()).toMatchObject({ status: "connected", refresh_failures: 1 });
    expect((await state()).unavailable_since).not.toBeNull();
    // Another refusal straight away is the same run of trouble, not a second strike.
    expect(await src.get()).toEqual({ ok: false, kind: "unavailable" });
    expect(await state()).toMatchObject({ status: "connected", refresh_failures: 1 });
    await backdate(11);
    expect(await src.get()).toEqual({ ok: false, kind: "unavailable" });
    expect(await state()).toMatchObject({ status: "connected", refresh_failures: 2 });
    await backdate(11);
    expect(await src.get()).toEqual({ ok: false, kind: "auth_revoked" });
    expect(await state()).toMatchObject({ status: "error", refresh_failures: 3 });
  });

  it("H10: a token blob copied onto another connection does not decrypt (the data is tied to the connection id)", async () => {
    const one = await stored("SYNTHETIC-access-x", "SYNTHETIC-refresh-x", 3600);
    const two = await stored("SYNTHETIC-access-y", "SYNTHETIC-refresh-y", 3600);
    const blob = await db.from("calendar_tokens").select("ciphertext, iv, auth_tag, expires_at").eq("connection_id", one.connectionId).single();
    await db.from("calendar_tokens").update(blob.data!).eq("connection_id", two.connectionId);
    const src = createTokenSource(db, config, a.tenantId, { id: two.connectionId });
    expect(await src.get()).toEqual({ ok: false, kind: "unavailable" });
    // The original still reads on its own connection.
    expect(await createTokenSource(db, config, a.tenantId, { id: one.connectionId }).get()).toEqual({ ok: true, accessToken: "SYNTHETIC-access-x" });
  });

  it("two requests that both need a refresh make ONE call to the token endpoint (a claim on the connection)", async () => {
    const { connectionId } = await stored("SYNTHETIC-access-old", "SYNTHETIC-refresh-4", -10);
    const f = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 150));
      return jsonRes(200, { access_token: "SYNTHETIC-access-4b", expires_in: 3600, scope: "s", token_type: "Bearer" });
    });
    const mk = () => createTokenSource(db, config, a.tenantId, { id: connectionId }, { fetch: f as unknown as typeof fetch, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 100))) });
    const results = await Promise.all([mk().get(), mk().get(), mk().get()]);
    expect(f).toHaveBeenCalledTimes(1);
    for (const r of results) expect(r).toEqual({ ok: true, accessToken: "SYNTHETIC-access-4b" });
  });

  it("disconnect revokes at Google (best effort) and deletes the tokens", async () => {
    const { connectionId } = await stored("SYNTHETIC-access-z", "SYNTHETIC-refresh-z", 3600);
    const seen: string[] = [];
    const f = (async (u: RequestInfo | URL, init?: RequestInit) => {
      seen.push(`${u instanceof Request ? u.url : String(u)} ${String(init?.body ?? "")}`);
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    expect(await disconnectConnection(db, config, a.tenantId, { id: connectionId }, { fetch: f })).toBe(true);
    expect(seen[0]).toContain("oauth2.googleapis.com/revoke");
    expect(seen[0]).toContain("SYNTHETIC-refresh-z");
    const tok = await db.from("calendar_tokens").select("connection_id").eq("connection_id", connectionId);
    expect(tok.data).toHaveLength(0);
  });
});

describe("nothing sensitive reaches the logs", () => {
  it("a booking, a failure and a retry write nothing to the console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const s = await newStaff(true);
    const h = await hold(s, slot());
    fake.failNext("create", "failed");
    await confirmVisit(deps(), a.tenantId, h.id);
    // A create that failed leaves the first visit waiting (P26: it is never failed), so its slot stays taken: book another.
    const h2 = await hold(s, slot(16));
    await confirmVisit(deps(), a.tenantId, h2.id);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    spies.forEach((x) => x.mockRestore());
    nextDay();
  });
});
