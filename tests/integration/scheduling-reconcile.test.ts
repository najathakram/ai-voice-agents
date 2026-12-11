/**
 * P26: the desired-state reconciler against the fake Google (decision O2, factory/briefs/2026-12-11-p26/decision.md).
 * The visit row is the truth; the engine compares it with what the calendar shows and repairs every difference on a usable
 * connection within N = 10 minutes. `w.minutes(env, n)` lets n minutes pass on the database clock and runs the job once per
 * minute. Each test names the wrong value the engine before P26 gave (see BUILD-REPORT.md, red-first table).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { cancelVisit, confirmVisit, finishVisit, moveVisit } from "@/modules/scheduling/book";
import { listCalendarLeftovers } from "@/modules/scheduling/queries";
import { ownerSql } from "../support/owner-sql";
import type { Env } from "../support/scheduling-world";
import { booked, db, defineWorld, hexOf, hold, ok } from "../support/scheduling-world";

const w = defineWorld("sched-rec", { firstDay: 12 });
const other = defineWorld("sched-rec-b", { firstDay: 12 });

let env: Env;
beforeAll(() => {
  env = w.makeEnv();
});

const eventsOf = (e: Env, id: string) => e.fake.eventsWithPrefix(hexOf(id));
const writes = (e: Env) => e.fake.count("create") + e.fake.count("patch") + e.fake.count("delete");
const asks = async (id: string) => (await w.sync(id)).problem ?? null;

/** A person with a calendar, a held visit on a fresh day, and the calendar id the fake knows it by. */
async function visitOn(e: Env, world = w, at = 15) {
  const staff = await e.newStaff(true);
  const v = await hold(world, e, staff, world.slot(at));
  return { staff, v, cal: e.calOf(staff) };
}

describe("409 on create: the id is already used", () => {
  it("409 then a cancelled GET bumps gen: the visit waits on gen 1 and the event is written under it next run", async () => {
    const { v, cal } = await visitOn(env);
    // The id of generation 0 is held by a cancelled event (a person deleted it): Google cannot take it again.
    env.fake.strictIds = true;
    env.fake.everCreated.push([cal, w.eventId(v.id, 0)]);
    env.fake.cancelledIds.add(`${cal}\u0000${w.eventId(v.id, 0)}`);
    const r = await confirmVisit(env.deps(), w.tenantId, v.id);
    expect(r.ok).toBe(false); // not booked: the event is not on the calendar yet
    const s = await w.sync(v.id);
    expect(s.status).toBe("pending_external");
    expect(s.gen).toBe(1);
    expect(eventsOf(env, v.id)).toHaveLength(0);
    await w.minutes(env, 2);
    expect((await w.sync(v.id)).status).toBe("confirmed");
    expect(eventsOf(env, v.id).map((x) => x.event.id)).toEqual([w.eventId(v.id, 1)]);
    env.fake.strictIds = false;
  }, 60_000);

  it("409 then 404 retries next run: no gen bump, the event is written under gen 0", async () => {
    const { v, cal } = await visitOn(env);
    env.fake.strictIds = true;
    env.fake.everCreated.push([cal, w.eventId(v.id, 0)]); // Google says the id exists, then cannot show it
    await confirmVisit(env.deps(), w.tenantId, v.id);
    const s = await w.sync(v.id);
    expect(s.status).toBe("pending_external");
    expect(s.gen).toBe(0);
    env.fake.strictIds = false;
    env.fake.everCreated.length = 0;
    await w.minutes(env, 2);
    expect((await w.sync(v.id)).status).toBe("confirmed");
    expect(eventsOf(env, v.id).map((x) => x.event.id)).toEqual([w.eventId(v.id, 0)]);
  }, 60_000);
});

describe("Google is slow or down", () => {
  it("confirm during backoff answers pending with no provider call", async () => {
    const { staff, v } = await visitOn(env);
    const second = await hold(w, env, staff, w.slot(18));
    env.fake.failNext("create", "unknown_before_apply");
    const first = await confirmVisit(env.deps(), w.tenantId, v.id);
    expect(first.ok).toBe(false);
    const created = env.fake.count("create");
    const answer = await confirmVisit(env.deps(), w.tenantId, second.id);
    expect(answer.ok).toBe(false);
    expect(answer.ok ? "" : answer.code).toBe("calendar_unavailable");
    expect(env.fake.count("create") - created).toBe(0);
    expect((await w.sync(second.id)).status).toBe("pending_external");
    await w.minutes(env, 12);
    expect((await w.sync(second.id)).status).toBe("confirmed");
  }, 60_000);

  it("Google down 60 min then recovers: no visit is confirmed without a 2xx, and it is repaired within 10 minutes of recovery", async () => {
    const { v } = await visitOn(env);
    env.fake.failAlways("create", "unknown_before_apply");
    env.fake.failAlways("get", "unknown_before_apply");
    await confirmVisit(env.deps(), w.tenantId, v.id);
    const seen = new Set<string>();
    await w.minutes(env, 60, async () => void seen.add((await w.sync(v.id)).status));
    expect([...seen].sort()).toEqual(["pending_external", "reconciliation_required"]);
    expect(eventsOf(env, v.id)).toHaveLength(0);
    env.fake.clearFaults();
    await w.minutes(env, 10);
    const s = await w.sync(v.id);
    expect(s.status).toBe("confirmed");
    expect(s.problem ?? null).toBeNull();
    expect(eventsOf(env, v.id)).toHaveLength(1);
  }, 120_000);
});

describe("the record RPC is the gate", () => {
  it("record refuses a stale version after a concurrent move: the caller hears pending and the next run writes the new time", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    await w.minutes(env, 1);
    const t2 = w.slot(16);
    const t3 = w.slot(17);
    let raced = false;
    env.fake.beforeWrite = async (op) => {
      if (op !== "patch" || raced) return;
      raced = true;
      // A second member moves the visit again while our patch for the first move is on its way.
      const second = await w.owner.client.rpc("appointment_move", { p_tenant_id: w.tenantId, p_id: id, p_starts_at: t3, p_staff_id: null });
      expect(second.error).toBeNull();
    };
    const moved = await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: t2 });
    env.fake.beforeWrite = undefined;
    expect(moved.ok).toBe(true);
    expect(moved.ok && moved.pending).toBe(true); // the version the caller wrote is stale: "your new time is reserved", not "moved"
    await w.minutes(env, 3);
    expect(eventsOf(env, id)[0]?.event.startsAt).toBe(t3);
    expect((await w.sync(id)).synced).toBe((await w.sync(id)).version);
  }, 60_000);

  it("the record function answers stale for a version that moved on", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    const s = await w.sync(id);
    const row = await w.row(id);
    const stale = await db.rpc("calendar_sync_record_service", {
      p_tenant_id: w.tenantId,
      p_id: id,
      p_version: (s.version ?? 0) - 1,
      p_connection_id: s.connectionId ?? null,
      p_gen: s.gen ?? 0,
      p_kind: "present",
      p_starts_at: row.starts_at,
      p_ends_at: row.ends_at,
    });
    expect(stale.error).toBeNull();
    expect(stale.data).toMatchObject({ recorded: false, reason: "stale" });
  }, 60_000);
});

describe("cancel and finish", () => {
  it("cancel deletes inline; a failed delete is repaired by the pass: 0 events of ours within 10 minutes", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    expect(eventsOf(env, id)).toHaveLength(1);
    env.fake.failNext("delete", "unknown_before_apply");
    const r = await cancelVisit(env.deps(), w.tenantId, id, "synthetic");
    expect(r.ok).toBe(true);
    expect(eventsOf(env, id)).toHaveLength(1); // the inline delete failed: the visit says it is being removed
    expect(r.ok && r.calendar).toBe("syncing");
    await w.minutes(env, 10);
    expect(eventsOf(env, id)).toHaveLength(0);
    expect((await w.sync(id)).status).toBe("cancelled");
  }, 60_000);

  it("undo of done keeps the current event: a completed visit is not deleted and returns to confirmed with its event", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    await w.travelTo(env, id, -2 * 3_600_000); // the visit's day has come
    const deletesBefore = env.fake.count("delete");
    ok(await finishVisit(env.deps(), w.tenantId, id, "completed"));
    await w.minutes(env, 3);
    expect(eventsOf(env, id)).toHaveLength(1);
    ok(await finishVisit(env.deps(), w.tenantId, id, "confirmed"));
    await w.minutes(env, 3);
    expect(eventsOf(env, id)).toHaveLength(1);
    expect(env.fake.count("delete") - deletesBefore).toBe(0);
  }, 60_000);
});

describe("a person edits Google", () => {
  it("a person's delete asks, never re-inserts", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    const cal = env.calOf(staff);
    const created = env.fake.count("create");
    expect(env.fake.remove(cal, w.eventId(id, 0))).toBe(true);
    await w.minutes(env, 10);
    expect(await asks(id)).toBe("removed_in_google");
    expect(eventsOf(env, id)).toHaveLength(0);
    expect(env.fake.count("create") - created).toBe(0);
    expect((await w.sync(id)).status).toBe("confirmed");
  }, 60_000);

  it("our stale late patch is repaired silently: the event ends at the row's times with no ask", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    env.fake.failNext("patch", "late_5xx"); // the move to 16:00 lands late
    await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(16) });
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(17) }));
    env.fake.landAll(); // the old patch lands after the newer one: the event shows 16:00 again
    await w.minutes(env, 10);
    expect(eventsOf(env, id)[0]?.event.startsAt).toBe(w.slot(17));
    expect(await asks(id)).toBeNull();
  }, 60_000);
});

describe("shared calendars: a calendar belongs to nobody in particular", () => {
  it("two connections on one calendar id keep both visits: 2 events, 0 deletes, 0 asks", async () => {
    const [a, b] = [await env.newStaff(false), await env.newStaff(false)];
    await env.connect(a, "shared-calendar");
    await env.connect(b, "shared-calendar");
    const [va, vb] = [await booked(w, env, a, w.slot(15)), await booked(w, env, b, w.slot(15))];
    const deletes = env.fake.count("delete");
    await w.minutes(env, 10);
    expect([va, vb].flatMap((id) => eventsOf(env, id))).toHaveLength(2);
    expect(env.fake.count("delete") - deletes).toBe(0);
    expect(await asks(va)).toBeNull();
    expect(await asks(vb)).toBeNull();
  }, 60_000);

  it("two tenants on one calendar id: 0 cross-tenant reads or deletes, and each list sends exactly 1 private filter", async () => {
    const envB = other.makeEnv({ shareWith: env });
    const a = await env.newStaff(false);
    const b = await envB.newStaff(false);
    await env.connect(a, "shared-by-tenants");
    await envB.connect(b, "shared-by-tenants");
    const va = await booked(w, env, a, w.slot(15));
    const vb = await booked(other, envB, b, other.slot(15));
    const before = env.fake.listFilters.length;
    const callsBefore = env.fake.calls.length;
    await w.minutes(env, 10, () => other.ageFast(1)); // the job serves both tenants; the other tenant's clocks move too
    const mine = [hexOf(va), hexOf(vb)];
    const touched = env.fake.calls.slice(callsBefore).filter(([op, , id]) => op === "delete" && id !== undefined && mine.some((h) => id.startsWith(h)));
    expect(touched).toHaveLength(0);
    expect(eventsOf(env, va)).toHaveLength(1);
    expect(eventsOf(env, vb)).toHaveLength(1);
    const filters = env.fake.listFilters.slice(before);
    expect(filters.length).toBeGreaterThan(0);
    expect(filters.every((f) => f === `rcpt_tenant=${w.tenantId}` || f === `rcpt_tenant=${other.tenantId}`)).toBe(true);
    // Each tenant's pass listed with its own filter and no other (a tenant never reads the other's events by listing).
    expect(new Set(filters)).toEqual(new Set([`rcpt_tenant=${w.tenantId}`, `rcpt_tenant=${other.tenantId}`]));
    expect(await asks(va)).toBeNull();
    expect((await other.sync(vb)).problem ?? null).toBeNull();
  }, 90_000);

  it("same id twice is reported: duplicate, 0 deletes", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    const cal = env.calOf(staff);
    const ev = env.fake.event(cal, w.eventId(id, 0))!;
    env.fake.addCopy(cal, { ...ev });
    const deletes = env.fake.count("delete");
    await w.minutes(env, 10);
    expect(await asks(id)).toBe("duplicate");
    expect(env.fake.count("delete") - deletes).toBe(0);
  }, 60_000);

  it("our property on an unmapped id: 0 writes", async () => {
    const staff = await env.newStaff(true);
    const cal = env.calOf(staff);
    env.fake.seed(cal, { id: "0123456789abcdef0123456789abcdef00", startsAt: w.slot(15), endsAt: w.slot(16), summary: "synthetic", location: null, tenant: w.tenantId, version: 1 });
    const before = writes(env);
    await w.minutes(env, 10);
    expect(writes(env) - before).toBe(0);
    expect(env.fake.event(cal, "0123456789abcdef0123456789abcdef00")).toBeDefined();
  }, 60_000);
});

describe("an incomplete or late listing decides nothing", () => {
  it("page 2 not fetched within budget: 0 gen bumps, 0 deletes, 0 asks and the events stay", async () => {
    const [a, b] = [await env.newStaff(false), await env.newStaff(false)];
    await env.connect(a, "paged-calendar");
    await env.connect(b, "paged-calendar");
    const ids = [await booked(w, env, a, w.slot(15)), await booked(w, env, b, w.slot(15))];
    env.fake.listPageSize = 1;
    env.fake.listFailFromPage = 2;
    const deletes = env.fake.count("delete");
    await w.minutes(env, 10);
    env.fake.listPageSize = 250;
    env.fake.listFailFromPage = null;
    for (const id of ids) {
      expect((await w.sync(id)).gen).toBe(0);
      expect(await asks(id)).toBeNull();
      expect(eventsOf(env, id)).toHaveLength(1);
    }
    expect(env.fake.count("delete") - deletes).toBe(0);
  }, 60_000);

  it("list lag omits a fresh insert: 0 gen bumps, 0 deletes, 0 asks and 1 event", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    env.fake.listLag.add(w.eventId(id, 0));
    const deletes = env.fake.count("delete");
    const created = env.fake.count("create");
    await w.minutes(env, 10);
    env.fake.listLag.clear();
    expect((await w.sync(id)).gen).toBe(0);
    expect(await asks(id)).toBeNull();
    expect(eventsOf(env, id)).toHaveLength(1);
    expect(env.fake.count("delete") - deletes).toBe(0);
    expect(env.fake.count("create") - created).toBe(0);
  }, 60_000);
});

describe("a connection that can no longer be used", () => {
  it("revoked connection: the confirmed visit stays confirmed with no_calendar, the event is listed as left behind, 0 writes", async () => {
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    const pending = await hold(w, env, staff, w.slot(18));
    env.fake.failAlways("create", "unknown_before_apply");
    await confirmVisit(env.deps(), w.tenantId, pending.id);
    env.fake.clearFaults();
    const before = writes(env);
    await env.disconnect(staff);
    await w.minutes(env, 3);
    expect(writes(env) - before).toBe(0);
    expect((await w.sync(id)).status).toBe("confirmed");
    expect(await asks(id)).toBe("no_calendar");
    expect((await w.sync(pending.id)).status).toBe("reconciliation_required"); // a waiting booking goes to a person at once
    const left = await listCalendarLeftovers(w.owner.client, w.tenantId);
    expect(left.map((l) => l.appointmentId)).toContain(id);
    expect(eventsOf(env, id)).toHaveLength(1);
  }, 60_000);
});

describe("a visit moved through a person without a calendar (P26 review 1, M1)", () => {
  /** Alice has a calendar, Carol has none, Dave has one: the row ends on Dave's calendar and nowhere else. */
  async function threeStepMove(passesBetween: number) {
    const [alice, carol, dave] = [await env.newStaff(true), await env.newStaff(false), await env.newStaff(true)];
    const id = await booked(w, env, alice, w.slot(15));
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: carol }));
    if (passesBetween > 0) await w.minutes(env, passesBetween);
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: dave }));
    await w.minutes(env, 10);
    return { id, alice, dave };
  }
  const expectEndsOnDave = async (r: { id: string; alice: string; dave: string }) => {
    const row = await w.row(r.id);
    const onDave = env.fake.event(env.calOf(r.dave), w.eventId(r.id, 1)) ?? env.fake.event(env.calOf(r.dave), w.eventId(r.id, 2));
    expect(onDave?.startsAt).toBe(new Date(String(row.starts_at)).toISOString());
    expect(eventsOf(env, r.id).filter((e) => e.calendarId === env.calOf(r.alice))).toHaveLength(0);
    expect(eventsOf(env, r.id)).toHaveLength(1);
    expect(await asks(r.id)).toBeNull();
    const s = await w.sync(r.id);
    expect(s.synced).toBe(s.version);
  };

  it("Alice -> Carol (no calendar) -> Dave with no pass in between: Dave's calendar has 1 event, Alice's 0, no ask", async () => {
    await expectEndsOnDave(await threeStepMove(0));
  }, 120_000);

  it("the same with passes while the visit is at Carol: the old event is gone first, then the next generation is written", async () => {
    await expectEndsOnDave(await threeStepMove(6));
  }, 120_000);

  it("a create that timed out but was applied at Bob, then Carol (no calendar), then Dave with no pass between: Bob's calendar ends with 0 events (a begun write is possibly there, never assumed absent)", async () => {
    const [alice, bob, carol, dave] = [await env.newStaff(true), await env.newStaff(true), await env.newStaff(false), await env.newStaff(true)];
    const id = await booked(w, env, alice, w.slot(15));
    env.fake.failNext("create", "unknown_after_apply"); // Bob's create lands in Google but the answer is lost
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: bob }));
    expect(eventsOf(env, id).some((e) => e.calendarId === env.calOf(bob))).toBe(true);
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: carol }));
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: dave }));
    await w.minutes(env, 10);
    const where = (staff: string) => eventsOf(env, id).filter((e) => e.calendarId === env.calOf(staff)).length;
    expect({ alice: where(alice), bob: where(bob), dave: where(dave) }).toEqual({ alice: 0, bob: 0, dave: 1 });
    expect(await asks(id)).toBeNull();
  }, 120_000);
});

describe("one visit that always fails does not stop the others (P26 review 1, M2)", () => {
  it("a create refused every time: the connection is not in backoff, the visit waits on its own clock, and the others are repaired within 10 minutes", async () => {
    const staff = await env.newStaff(true);
    const y = await booked(w, env, staff, w.slot(16));
    const z = await booked(w, env, staff, w.slot(20));
    const x = await hold(w, env, staff, w.slot(14));
    env.fake.failAlways("create", "failed");
    expect((await confirmVisit(env.deps(), w.tenantId, x.id)).ok).toBe(false);
    const conn = (await w.sync(x.id)).connectionId!;
    const afterFirst = await db.from("calendar_connections").select("sync_backoff_until").eq("id", conn).single();
    expect(afterFirst.data?.sync_backoff_until ?? null).toBeNull(); // a refusal of one visit is not a failure of the connection
    const waiting = await w.row(x.id);
    expect(waiting.next_sync_at).not.toBeNull(); // the visit has its own next try
    expect(new Date(String(waiting.next_sync_at)).getTime()).toBeGreaterThan(Date.now());
    // Y moves (the person is in Google's way: the patch fails once, so the job has to repair it), Z's event is dragged by a person.
    env.fake.failNext("patch", "unknown_before_apply");
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id: y, startsAt: w.slot(18) }));
    expect(env.fake.drag(env.calOf(staff), w.eventId(z, 0), w.slot(9), w.slot(10))).toBe(true);
    await w.minutes(env, 10);
    expect(eventsOf(env, y)[0]?.event.startsAt).toBe(w.slot(18));
    expect(await asks(z)).toBe("edited_in_google");
    expect((await w.sync(x.id)).status).toBe("pending_external");
    expect(env.fake.count("create")).toBeGreaterThan(2); // X is still being tried, on its own clock
    env.fake.clearFaults();
  }, 120_000);
});

describe("generation limit", () => {
  it("gen 255 asks instead of wrapping: refused, gen stays 255", async () => {
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const id = await booked(w, env, alice, w.slot(15));
    ownerSql(`select set_config('app.appointment_write', 'on', true); update public.appointments set calendar_event_gen = 255 where id = '${id}';`);
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: bob })); // to another calendar
    const s = await w.sync(id);
    expect(s.problem).toBe("refused");
    expect(s.gen).toBe(255);
  }, 60_000);
});

describe("a delete planned for a visit with no calendar rests on a fresh read of the row (P26-F1)", () => {
  it.each(["alice", "dan"] as const)("at generation 255 a visit that gets its calendar back (%s) between the plan and the delete: its event stays only on the calendar it belongs to", async (back) => {
    const [alice, carol, dan] = [await env.newStaff(true), await env.newStaff(false), await env.newStaff(true)];
    // X comes first in Alice's listing and its event carries an older stamp with other times, so the pass PATCHES it before it reaches V.
    const x = await booked(w, env, alice, w.slot(14));
    const xEvent = env.fake.event(env.calOf(alice), w.eventId(x, 0))!;
    expect((await w.sync(x)).version).toBeGreaterThan(0);
    Object.assign(xEvent, { startsAt: w.slot(9), endsAt: w.slot(10), version: 0 });
    // V is at generation 255 (the trigger cannot take a new one) with its event under that generation on Alice's calendar.
    const v = await booked(w, env, alice, w.slot(16));
    const row = await w.row(v);
    ownerSql(`select set_config('app.appointment_write', 'on', true); update public.appointments set calendar_event_gen = 255 where id = '${v}';`);
    expect(env.fake.remove(env.calOf(alice), w.eventId(v, 0))).toBe(true);
    env.fake.seed(env.calOf(alice), {
      id: w.eventId(v, 255),
      startsAt: new Date(String(row.starts_at)).toISOString(),
      endsAt: new Date(String(row.ends_at)).toISOString(),
      summary: "synthetic",
      location: null,
      tenant: w.tenantId,
      version: Number(row.sync_version),
    });
    // V moves to a person with no calendar: no copy is wanted anywhere, so the pass plans a delete of the 255 event.
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id: v, startsAt: w.slot(16), staffId: carol }));
    expect(await w.sync(v)).toMatchObject({ gen: 255, connectionId: null });
    // Between the plan and the delete (X's patch is the first write of the pass) V gets a calendar again, Alice's or Dan's: no new generation at 255.
    let moved = false;
    env.fake.beforeWrite = async (op, _calendar, eventId) => {
      if (op !== "patch" || eventId !== w.eventId(x, 0) || moved) return;
      moved = true;
      ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id: v, startsAt: w.slot(16), staffId: back === "alice" ? alice : dan }));
    };
    await w.listIn(env.connIds.get(alice)!, 0);
    await env.job();
    env.fake.beforeWrite = undefined;
    expect(moved, "the pass reached X's patch, so V moved back between the plan and the delete").toBe(true);
    expect(await w.sync(v)).toMatchObject({ gen: 255, problem: "refused" }); // a person is asked, as for any change at 255
    const deletesOfV = env.fake.calls.filter(([op, , id]) => op === "delete" && id === w.eventId(v, 255));
    if (back === "alice") {
      // Its calendar again: the 255 event is its current copy and stays.
      expect(eventsOf(env, v).map((e) => e.event.id)).toEqual([w.eventId(v, 255)]);
      expect(deletesOfV).toEqual([]); // no delete of V's event was even sent
    } else {
      // Another calendar: Alice's copy is a stray there and goes (it would stay forever otherwise).
      expect(eventsOf(env, v)).toEqual([]);
      expect(deletesOfV).toHaveLength(1);
    }
  }, 120_000);
});

describe("completed and no_show visits are live for the calendar: no stray old copy survives (INV-7b, P26-F1)", () => {
  it.each(["completed", "no_show"] as const)("a visit finished as %s before its move was written: the new copy is written, then the old one goes", async (outcome) => {
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const id = await booked(w, env, alice, w.slot(15));
    env.fake.failAlways("create", "unknown_before_apply"); // Bob's calendar does not answer
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: bob }));
    await w.travelTo(env, id, -2 * 3_600_000); // the visit's day has come
    ok(await finishVisit(env.deps(), w.tenantId, id, outcome));
    expect(eventsOf(env, id).map((e) => e.calendarId)).toEqual([env.calOf(alice)]); // the old copy waits for the new one
    env.fake.clearFaults();
    await w.minutes(env, 12); // the design's bound: synced within 10 minutes of Google answering again
    const s = await w.sync(id);
    expect(s.status).toBe(outcome);
    expect(s.synced).toBe(s.version);
    // The old copy goes with the first listing of Alice's calendar after that: pin it (L-058) instead of waiting for the jitter.
    await w.listIn(env.connIds.get(alice)!, 0);
    await env.job();
    expect(eventsOf(env, id).map((e) => [e.calendarId, e.event.id])).toEqual([[env.calOf(bob), w.eventId(id, 1)]]);
    expect(await asks(id)).toBeNull();
  }, 120_000);
});
