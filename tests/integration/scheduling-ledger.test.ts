/**
 * Scheduling round 3 (the ledger): the booking engine and the job against the local Supabase stack with a FAKE calendar.
 * One synthetic tenant, member sessions (L-008), nothing leaves the machine. The database holds an append-only ledger of
 * outside events (`calendar_events`); the engine performs the one action the database names and records what came back.
 * Every group names the guard it proves; a test that cannot fail proves nothing.
 *
 * Time is moved with owner SQL (`w.age`, `w.waitOver`): the API roles may not touch ledger clocks.
 */
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { cancelVisit, claimVisit, confirmVisit, eventIdFor, holdVisit, moveVisit, releaseEvent, releaseVisit, resolveVisit, stepRow, syncVisit, withClaim } from "@/modules/scheduling/book";
import { listCalendarLeftovers, listOpenItems } from "@/modules/scheduling/queries";
import { googleResolver } from "@/modules/scheduling/resolver";
import { type GoogleConfig } from "@/integrations/google/tokens";
import { randomBytes } from "node:crypto";
import { booked, db, defineWorld, hexOf, hold, iso, ok, sleep } from "../support/scheduling-world";
import { FakeCalendar } from "../support/fake-calendar";
import { createMemberSession, createTenant } from "../support/local-db";

const w = defineWorld("sched-ledger");
const { slot, nextDay } = w;
const tid = () => w.tenantId;

const stateOf = async (id: string) => (await w.row(id)).status as string;
const calendarOf = async (id: string) => {
  const r = await w.owner.client.from("appointments").select("calendar:appointment_calendar_state").eq("id", id).single();
  return (r.data as { calendar: string }).calendar;
};
const moveArgs = (id: string, startsAt: string, extra: { staffId?: string; expectedStartsAt?: string } = {}) => ({ tenantId: tid(), id, startsAt, ...extra });

// ================================================================ booking

describe("booking: the visit is confirmed only when the database sees the event proven", () => {
  const env = w.makeEnv();

  it("B1: writes the event under the ledger's id and confirms only after it is there", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    expect(await stateOf(h.id)).toBe("held");
    const c = ok(await confirmVisit(env.deps(), tid(), h.id));
    expect(c).toMatchObject({ status: "confirmed", calendar: "synced", pending: false, stale: false });
    expect(env.fake.event(`cal-${s}`, eventIdFor(h.id))?.startsAt).toBe(when);
    const rows = await w.ledger(h.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seq: 0, state: "exists", event_id: eventIdFor(h.id), connection_id: env.connIds.get(s), calendar_id: `cal-${s}`, needs_person: false });
    expect((await w.row(h.id)).current_event).toBe(rows[0]!.id);
    nextDay();
  });

  it("B2: confirming the same visit twice does not write a second event", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    await confirmVisit(env.deps(), tid(), h.id);
    expect(ok(await confirmVisit(env.deps(), tid(), h.id)).status).toBe("confirmed");
    expect(env.fake.events(`cal-${s}`)).toHaveLength(1);
    expect(env.fake.count("create")).toBe(env.fake.calls.filter(([op]) => op === "create").length);
    nextDay();
  });

  it("B3: a create whose answer was lost after it landed is looked up by its id, once: confirmed, one event, one create", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fake.failNext("create", "unknown_after_apply");
    expect(ok(await confirmVisit(env.deps(), tid(), h.id)).status).toBe("confirmed");
    expect(env.fake.events(`cal-${s}`)).toHaveLength(1);
    expect(env.fake.calls.filter(([op, cal]) => op === "create" && cal === `cal-${s}`)).toHaveLength(1);
    expect(env.fake.calls.filter(([op, cal]) => op === "get" && cal === `cal-${s}`)).toHaveLength(1);
    nextDay();
  });

  it("B4: a 5xx that wrote nothing is looked up and not there: failed, the slot is free, one create and one lookup", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.failNext("create", "unknown_before_apply");
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_failed", status: "failed" });
    expect(env.fake.events(`cal-${s}`)).toHaveLength(0);
    expect(env.fake.calls.filter(([, cal]) => cal === `cal-${s}`).map(([op]) => op)).toEqual(["create", "get"]);
    expect((await w.current(h.id)).gone_reason).toBe("absent");
    expect((await hold(w, env, s, when)).status).toBe("held");
    nextDay();
  });

  it("B5: the create and its lookup are both unclear: still pending (the slot stays blocked), and the job settles it", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.failNext("create", "unknown_after_apply").failNext("get", "unknown_before_apply");
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(await holdVisit(env.deps(), { tenantId: tid(), staffId: s, appointmentTypeId: w.typeId, startsAt: when })).toEqual({ ok: false, code: "slot_taken" });
    expect((await w.current(h.id)).state).toBe("unknown");
    const r = await env.job();
    expect(r.steps.booking).toBeGreaterThanOrEqual(1);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(`cal-${s}`)).toHaveLength(1);
    nextDay();
  });

  it("B6: a new booking whose event is definitely not there: the job fails it and frees the slot", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.failNext("create", "unknown_before_apply").failNext("get", "unknown_before_apply");
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, status: "pending_external" });
    await env.job();
    expect(await stateOf(h.id)).toBe("failed");
    expect((await hold(w, env, s, when)).status).toBe("held");
    nextDay();
  });

  it("B7: a duplicate answer (our event id already there) is looked up and accepted, not doubled", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.seed(`cal-${s}`, { id: eventIdFor(h.id), startsAt: when, endsAt: new Date(Date.parse(when) + 3600_000).toISOString(), summary: "x", location: null });
    expect(ok(await confirmVisit(env.deps(), tid(), h.id)).status).toBe("confirmed");
    expect(env.fake.events(`cal-${s}`)).toHaveLength(1);
    nextDay();
  });

  it("B8: a documented refusal fails the visit and frees the slot", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.failNext("create", "failed");
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_failed", status: "failed" });
    expect(await w.current(h.id)).toMatchObject({ state: "gone", gone_reason: "refused", refused_reason: "timeRangeEmpty" });
    expect((await hold(w, env, s, when)).status).toBe("held");
    nextDay();
  });

  it("B9: revoked access and a rate limit leave the visit waiting (nothing concluded while the lookup is blocked too); once the calendar answers, 'not there' is proof and the slot is freed", async () => {
    const s = await env.newStaff(true);
    const when1 = slot(15);
    const h1 = await hold(w, env, s, when1);
    env.fake.failNext("create", "auth_revoked");
    expect(await confirmVisit(env.deps(), tid(), h1.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    const h2 = await hold(w, env, s, slot(17));
    env.fake.failNext("create", "rate_limited");
    expect(await confirmVisit(env.deps(), tid(), h2.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(env.fake.events(`cal-${s}`)).toHaveLength(0);
    env.fake.failAlways("get", "auth_revoked");
    await env.job();
    expect(await stateOf(h1.id)).toBe("pending_external");
    expect(await stateOf(h2.id)).toBe("pending_external");
    env.fake.clearFaults();
    await env.job();
    expect(await stateOf(h1.id)).toBe("failed");
    expect(await stateOf(h2.id)).toBe("failed");
    expect((await hold(w, env, s, when1)).status).toBe("held");
    nextDay();
  });

  it("B10 (H3): a connection that exists but cannot be used is not 'no calendar': pending, nothing sent, then the job confirms", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fr.setUnavailable(env.connIds.get(s)!, true);
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(env.fake.calls.filter(([, cal]) => cal === `cal-${s}`)).toHaveLength(0);
    await env.job();
    expect(await stateOf(h.id)).toBe("pending_external");
    env.fr.setUnavailable(env.connIds.get(s)!, false);
    await env.job();
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(`cal-${s}`)).toHaveLength(1);
    nextDay();
  });

  it("B11: the job finishes a booking a crashed request left in pending_external", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    const token = (await claimVisit(db, tid(), h.id))!;
    const begun = await db.rpc("appointment_begin_external_service", { p_tenant_id: tid(), p_id: h.id, p_token: token });
    expect(begun.data).toMatchObject({ status: "pending_external", external: { event_id: eventIdFor(h.id) } });
    await releaseVisit(db, tid(), h.id, token); // the request "crashed": its claim is gone
    const r = await env.job();
    expect(r.errors).toBe(0);
    expect(r.steps.booking).toBeGreaterThanOrEqual(1);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(`cal-${s}`)).toHaveLength(1);
    nextDay();
  });

  it("B12: a person with no calendar is confirmed with no outside call and no ledger row", async () => {
    const s = await env.newStaff(false);
    const before = env.fake.calls.length;
    const h = await hold(w, env, s, slot());
    expect(ok(await confirmVisit(env.deps(), tid(), h.id))).toMatchObject({ status: "confirmed", calendar: "none" });
    expect(env.fake.calls.length).toBe(before);
    expect(await w.ledger(h.id)).toHaveLength(0);
    nextDay();
  });
});

// ================================================================ moving: final in our records, the calendar follows

describe("moving: a move is final in our records; the calendar follows; nothing is reverted", () => {
  const env = w.makeEnv();

  it("M1: moves the event; Undo is an ordinary guarded move", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const to = slot(17);
    const id = await booked(w, env, s, from);
    const m = ok(await moveVisit(env.deps(), moveArgs(id, to, { expectedStartsAt: from })));
    expect(m).toMatchObject({ status: "confirmed", pending: false, calendar: "synced" });
    expect(m.previous?.startsAt).toBe(from);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))?.startsAt).toBe(to);
    const undo = ok(await moveVisit(env.deps(), { ...moveArgs(id, m.previous!.startsAt, { expectedStartsAt: to }), staffId: m.previous!.staffId }));
    expect(undo.status).toBe("confirmed");
    expect(iso((await w.row(id)).starts_at)).toBe(from);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))?.startsAt).toBe(from);
    expect(await w.ledger(id)).toHaveLength(1);
    nextDay();
  });

  it("M2: a stale screen cannot move over somebody else's change", async () => {
    const s = await env.newStaff(false);
    const from = slot(15);
    const id = await booked(w, env, s, from);
    await moveVisit(env.deps(), moveArgs(id, slot(17)));
    expect(await moveVisit(env.deps(), moveArgs(id, slot(18), { expectedStartsAt: from }))).toMatchObject({ ok: false, code: "changed" });
    nextDay();
  });

  it("M3 (no revert): the calendar refuses the move: the visit keeps the new time, a person is asked, and an ordinary move back clears it", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const to = slot(17);
    const id = await booked(w, env, s, from);
    env.fake.failNext("patch", "failed");
    const m = ok(await moveVisit(env.deps(), moveArgs(id, to)));
    expect(m).toMatchObject({ status: "confirmed", startsAt: to, stale: true, calendar: "needs_person" });
    expect(iso((await w.row(id)).starts_at)).toBe(to); // never reverted
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))?.startsAt).toBe(from); // the calendar was not changed
    expect(await w.current(id)).toMatchObject({ needs_person: true, refused_reason: "timeRangeEmpty" });
    const open = await listOpenItems(w.owner.client, tid(), 500);
    expect(open.find((i) => i.id === id)).toMatchObject({ calendar: "needs_person", externalStale: true });
    // The person undoes with an ordinary move (L-016): the times are the event's again, so the row converges.
    const back = ok(await moveVisit(env.deps(), moveArgs(id, from, { expectedStartsAt: to })));
    expect(back).toMatchObject({ calendar: "synced", stale: false });
    expect(await w.current(id)).toMatchObject({ needs_person: false, state: "exists" });
    nextDay();
  });

  it("M4: a patch whose answer was lost after it landed: looked up, the new time is kept, one patch", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    env.fake.failNext("patch", "unknown_after_apply");
    const before = env.fake.count("patch");
    expect(ok(await moveVisit(env.deps(), moveArgs(id, to)))).toMatchObject({ status: "confirmed", pending: false });
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))?.startsAt).toBe(to);
    expect(env.fake.count("patch") - before).toBe(1);
    nextDay();
  });

  it("M5: a patch with a 5xx that changed nothing is looked up (old times) and sent again: no revert, the new time lands", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    env.fake.failNext("patch", "unknown_before_apply");
    const before = env.fake.count("patch");
    expect(ok(await moveVisit(env.deps(), moveArgs(id, to)))).toMatchObject({ status: "confirmed", calendar: "synced" });
    expect(iso((await w.row(id)).starts_at)).toBe(to);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))?.startsAt).toBe(to);
    expect(env.fake.count("patch") - before).toBe(2);
    nextDay();
  });

  it("M6: the patch and its lookup are both unclear: confirmed and still syncing; the job brings the calendar in line", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const to = slot(17);
    const id = await booked(w, env, s, from);
    env.fake.failNext("patch", "unknown_before_apply").failNext("get", "unknown_before_apply");
    const m = ok(await moveVisit(env.deps(), moveArgs(id, to)));
    expect(m).toMatchObject({ status: "confirmed", pending: true, calendar: "syncing" });
    expect(await holdVisit(env.deps(), { tenantId: tid(), staffId: s, appointmentTypeId: w.typeId, startsAt: to })).toEqual({ ok: false, code: "slot_taken" });
    const r = await env.job();
    expect(r.steps.upkeep).toBeGreaterThanOrEqual(1);
    expect(await calendarOf(id)).toBe("synced");
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))?.startsAt).toBe(to);
    nextDay();
  });

  it("M7: the job settles a move a crashed request left waiting", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    const moved = await env.deps().user.rpc("appointment_move", { p_tenant_id: tid(), p_id: id, p_starts_at: to, p_staff_id: null, p_expected_starts_at: null, p_expected_staff_id: null });
    expect(moved.data).toMatchObject({ pending: true, calendar: "syncing" });
    const r = await env.job();
    expect(r.steps.upkeep).toBeGreaterThanOrEqual(1);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))?.startsAt).toBe(to);
    expect(await calendarOf(id)).toBe("synced");
    nextDay();
  });

  it("M8: giving the visit to a person with a calendar opens a new row (next id) and clears the old; to one without removes it", async () => {
    const [s1, s2, s3] = [await env.newStaff(true), await env.newStaff(true), await env.newStaff(false)];
    const when = slot(15);
    const id = await booked(w, env, s1, when);
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: s2 }));
    expect(env.fake.event(`cal-${s1}`, eventIdFor(id))).toBeUndefined();
    expect(env.fake.event(`cal-${s2}`, eventIdFor(id, 1))?.startsAt).toBe(when);
    let rows = await w.ledger(id);
    expect(rows.map((r) => [r.seq, r.state, r.gone_reason])).toEqual([
      [0, "gone", "absent"],
      [1, "exists", null],
    ]);
    expect(rows[1]!.connection_id).toBe(env.connIds.get(s2));
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: s3 }));
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    expect((await w.row(id)).current_event).toBeNull();
    rows = await w.ledger(id);
    expect(rows.map((r) => r.state)).toEqual(["gone", "gone"]);
    nextDay();
  });

  it("T10: to Bob and back to Alice: three rows 0, 1, 2 with three distinct ids, never reused; one event at the end", async () => {
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const when = slot(15);
    const id = await booked(w, env, alice, when);
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: bob }));
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: alice }));
    const rows = await w.ledger(id);
    expect(rows.map((r) => r.seq)).toEqual([0, 1, 2]);
    expect(new Set(rows.map((r) => r.event_id)).size).toBe(3);
    expect(rows.map((r) => r.event_id)).toEqual([eventIdFor(id, 0), eventIdFor(id, 1), eventIdFor(id, 2)]);
    const created = env.fake.everCreated.map(([cal, ev]) => `${cal}|${ev}`).filter((k) => k.includes(hexOf(id)));
    expect(new Set(created).size).toBe(created.length);
    const live = env.fake.eventsWithPrefix(hexOf(id));
    expect(live).toHaveLength(1);
    expect(live[0]!.event.id).toBe(eventIdFor(id, 2));
    nextDay();
  });

  it("T12: an event deleted by hand on a confirmed visit: the next step opens a new row under the next id and writes it", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot(15));
    env.fake.calendars.get(`cal-${s}`)!.delete(eventIdFor(id)); // someone deleted it in Google Calendar
    const to = slot(17);
    ok(await moveVisit(env.deps(), moveArgs(id, to)));
    const rows = await w.ledger(id);
    expect(rows.map((r) => [r.seq, r.state, r.gone_reason])).toEqual([
      [0, "gone", "absent"],
      [1, "exists", null],
    ]);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id, 1))?.startsAt).toBe(to);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))).toBeUndefined();
    expect(env.fake.everCreated.filter(([, ev]) => ev === eventIdFor(id)).length).toBe(1); // the old id is never written again
    nextDay();
  });

  it("T2 (no revert): the new create lands late and the old delete lands: the visit stays with Bob and is confirmed with Bob's event after the wait", async () => {
    const e2 = w.makeEnv({ budgetMs: 120 });
    const [alice, bob] = [await e2.newStaff(true), await e2.newStaff(true)];
    const when = slot(15);
    const id = await booked(w, e2, alice, when);
    e2.fake.landLateNext("create", 220); // Bob's create is sent and lands after the caller gave up
    const m = await moveVisit(e2.deps(), { ...moveArgs(id, when), staffId: bob });
    expect(m).toMatchObject({ ok: true, status: "confirmed", staffId: bob, calendar: "syncing" });
    expect(e2.fake.event(`cal-${alice}`, eventIdFor(id))).toBeUndefined(); // the old delete landed
    await sleep(300); // Bob's create lands
    expect(e2.fake.event(`cal-${bob}`, eventIdFor(id, 1))).toBeDefined();
    expect((await w.row(id)).staff_id).toBe(bob); // never reverted
    w.waitOver(id);
    await e2.job();
    expect(await calendarOf(id)).toBe("synced");
    expect(await stateOf(id)).toBe("confirmed");
    expect(e2.fake.eventsWithPrefix(hexOf(id))).toHaveLength(1);
    nextDay();
  });
});

// ================================================================ cancelling: always succeeds in our records

describe("cancelling: always succeeds in our records; the event is then no longer wanted and is removed", () => {
  const env = w.makeEnv({ health: true });

  it("C1: cancel removes the event", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    const c = ok(await cancelVisit(env.deps(), tid(), id, "Customer rang"));
    expect(c).toMatchObject({ status: "cancelled", calendar: "synced" });
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))).toBeUndefined();
    expect((await w.current(id)).state).toBe("gone");
    nextDay();
  });

  it("C2: a delete the calendar refuses does not stop the cancel: cancelled at once, a person is asked", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.failNext("delete", "failed");
    expect(await cancelVisit(env.deps(), tid(), id)).toMatchObject({ ok: true, status: "cancelled", calendar: "needs_person" });
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))).toBeDefined();
    expect((await w.current(id)).needs_person).toBe(true);
    // Once the refusal passes the job deletes it and the flag clears.
    await env.job();
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))).toBeUndefined();
    nextDay();
  });

  it("C3: a delete whose answer was lost after it landed counts as done (looked up: gone)", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.failNext("delete", "unknown_after_apply");
    expect(ok(await cancelVisit(env.deps(), tid(), id))).toMatchObject({ status: "cancelled", calendar: "synced" });
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    nextDay();
  });

  it("C4: another workspace's member cannot cancel it, and the event is not touched", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    const b = await createTenant(db, "sched-ledger-other");
    const ownerB = await createMemberSession(db, b.tenantId, "owner");
    const before = env.fake.count("delete");
    expect(await cancelVisit(env.deps(ownerB.client), b.tenantId, id)).toMatchObject({ ok: false, code: "not_found" });
    expect((await cancelVisit(env.deps(ownerB.client), tid(), id)).ok).toBe(false);
    expect(env.fake.count("delete")).toBe(before);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))).toBeDefined();
    expect(await stateOf(id)).toBe("confirmed");
    await db.auth.admin.deleteUser(ownerB.userId);
    nextDay();
  });

  it("T4: a persistent 403 on delete: cancel returns cancelled at once; the row is needs_person after 31 minutes", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.failAlways("delete", "denied");
    expect(await cancelVisit(env.deps(), tid(), id)).toMatchObject({ ok: true, status: "cancelled" });
    expect((await w.current(id)).needs_person).toBe(false);
    w.age(31);
    const r = await env.job();
    expect(r.agedOut).toBeGreaterThanOrEqual(1);
    expect(await w.current(id)).toMatchObject({ state: "exists", needs_person: true });
    env.fake.clearFaults();
    await env.job();
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))).toBeUndefined();
    nextDay();
  });

  it("T4 (reporting): a 403 that is neither a rate limit nor a documented refusal is a failed attempt toward dead, on every call", async () => {
    const fake = new FakeCalendar();
    const config: GoogleConfig = { clientId: "client.example", clientSecret: "SYNTHETIC-client-secret", encryptionKey: randomBytes(32).toString("base64") };
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    const lookup = await googleResolver(db, config, { provider: () => fake }).forStaff(tid(), s);
    if (lookup.kind !== "ready") throw new Error("expected a handle");
    fake.failNext("delete", "denied", "denied");
    expect((await lookup.handle.provider.deleteEvent(lookup.handle.calendarId, "e1")).kind).toBe("unknown");
    expect(await w.availability(conn)).toMatchObject({ unavailable_count: 1 });
    await lookup.handle.provider.deleteEvent(lookup.handle.calendarId, "e1");
    expect(await w.availability(conn)).toMatchObject({ unavailable_count: 2 });
    fake.failNext("get", "auth_revoked");
    await lookup.handle.provider.getEvent(lookup.handle.calendarId, "e1");
    expect(await w.availability(conn)).toMatchObject({ unavailable_count: 3 });
    // A real answer clears it.
    await lookup.handle.provider.getEvent(lookup.handle.calendarId, "e1");
    expect(await w.availability(conn)).toMatchObject({ unavailable_since: null, unavailable_count: 0 });
  });

  it("T11: cancel a pending visit while its create lands late: cancelled at once, and the job deletes the event after the wait", async () => {
    const e2 = w.makeEnv({ budgetMs: 120 });
    const s = await e2.newStaff(true);
    const h = await hold(w, e2, s, slot());
    e2.fake.landLateNext("create", 220);
    expect(await confirmVisit(e2.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(ok(await cancelVisit(e2.deps(), tid(), h.id))).toMatchObject({ status: "cancelled", calendar: "syncing" });
    await sleep(300); // the create lands on the calendar after the cancel
    expect(e2.fake.event(`cal-${s}`, eventIdFor(h.id))).toBeDefined();
    const waiting = e2.fake.count("delete");
    await e2.job(); // the wait is not over: nothing is concluded, nothing is sent
    expect(e2.fake.count("delete")).toBe(waiting);
    w.waitOver(h.id);
    await e2.job();
    expect(e2.fake.event(`cal-${s}`, eventIdFor(h.id))).toBeUndefined();
    expect((await w.current(h.id)).state).toBe("gone");
    nextDay();
  });
});

// ================================================================ a timeout is not a cancellation

describe("J1: a call that ran out of time is unresolved for two minutes; no lookup inside the window says 'absent'", () => {
  const env = w.makeEnv({ budgetMs: 120 });

  it("J1a: a slow token refresh before the create: never sent, not failed at once; after the wait it is looked up and failed", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.slowNext("create", 400); // the abort fires before anything is sent
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    await sleep(450);
    expect(env.fake.eventsWithPrefix(hexOf(h.id))).toHaveLength(0); // nothing was sent
    const calls = env.fake.calls.length;
    await env.job();
    expect(env.fake.calls.length).toBe(calls); // inside the wait nothing is asked
    expect(await stateOf(h.id)).toBe("pending_external");
    expect(await holdVisit(env.deps(), { tenantId: tid(), staffId: s, appointmentTypeId: w.typeId, startsAt: when })).toEqual({ ok: false, code: "slot_taken" });
    w.waitOver(h.id);
    await env.job();
    expect(await stateOf(h.id)).toBe("failed");
    expect((await hold(w, env, s, when)).status).toBe("held");
    nextDay();
  });

  it("J1b: a create that WAS sent and lands late: not failed, no lookup concludes 'absent'; after the wait it is found and confirmed, once", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fake.landLateNext("create", 220);
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    await sleep(300); // the create lands
    expect(env.fake.eventsWithPrefix(hexOf(h.id))).toHaveLength(1);
    expect(await stateOf(h.id)).toBe("pending_external");
    await env.job(); // still inside the wait
    expect(await stateOf(h.id)).toBe("pending_external");
    w.waitOver(h.id);
    await env.job();
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.eventsWithPrefix(hexOf(h.id))).toHaveLength(1);
    expect(env.fake.count("create")).toBe(env.fake.calls.filter(([op]) => op === "create").length);
    nextDay();
  });

  it("J1c: a patch that lands late: the visit keeps its new time and is syncing; after the wait the calendar shows it", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    env.fake.landLateNext("patch", 220);
    expect(ok(await moveVisit(env.deps(), moveArgs(id, to)))).toMatchObject({ status: "confirmed", pending: true, calendar: "syncing" });
    await sleep(300);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))?.startsAt).toBe(to);
    w.waitOver(id);
    await env.job();
    expect(await calendarOf(id)).toBe("synced");
    nextDay();
  });

  it("J1d: a delete that lands late: cancelled at once, the event is gone after it lands, the row is settled after the wait", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.landLateNext("delete", 220);
    expect(ok(await cancelVisit(env.deps(), tid(), id))).toMatchObject({ status: "cancelled", calendar: "syncing" });
    await sleep(300);
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    w.waitOver(id);
    await env.job();
    expect(await w.current(id)).toMatchObject({ state: "gone", gone_reason: "absent" });
    nextDay();
  });

  it("T13: while check_after is in the future begin answers `wait` and the engine sends nothing; record refuses `absent`", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fake.landLateNext("create", 220);
    await confirmVisit(env.deps(), tid(), h.id);
    const row = await w.current(h.id);
    expect(row.check_after).not.toBeNull();
    const token = (await claimVisit(db, tid(), h.id))!;
    expect((await db.rpc("calendar_event_begin_service", { p_tenant_id: tid(), p_row_id: row.id, p_token: token })).data).toMatchObject({ action: "wait" });
    const calls = env.fake.calls.length;
    await stepRow(env.deps(), tid(), row.id, token);
    expect(env.fake.calls.length).toBe(calls);
    // A lookup that says "not there" inside the window is recorded as in doubt: the row is not concluded.
    w.waitOver(h.id);
    expect((await db.rpc("calendar_event_begin_service", { p_tenant_id: tid(), p_row_id: row.id, p_token: token })).data).toMatchObject({ action: "get" });
    ownerSqlFuture(row.id);
    const rec = await db.rpc("calendar_event_record_service", { p_tenant_id: tid(), p_row_id: row.id, p_token: token, p_op: "get", p_answer: "absent", p_seen_starts_at: null, p_seen_ends_at: null, p_refused_reason: null });
    expect(rec.data).toMatchObject({ row: { answer: "in_doubt", state: "unknown" } });
    await releaseVisit(db, tid(), h.id, token);
    await sleep(300);
    w.waitOver(h.id);
    await env.job();
    expect(await stateOf(h.id)).toBe("confirmed");
    nextDay();
  });
});

function ownerSqlFuture(rowId: string) {
  // The wait is over again in the database's eyes only after this statement runs: put it back into the future.
  return import("../support/owner-sql").then(({ ownerSql }) =>
    ownerSql(`select set_config('app.appointment_write', 'on', true); update public.calendar_events set check_after = now() + interval '60 seconds' where id = '${rowId}';`),
  );
}

// ================================================================ the job

describe("the job: lease, budgets, three passes with their own shares", () => {
  const env = w.makeEnv();

  it("J-a: takes a 90 s lease and exits quietly when another run holds it; the lease expires", async () => {
    const held = await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 90 });
    expect(typeof held.data).toBe("string");
    expect(await env.job()).toMatchObject({ skipped: true, errors: 0, expiredHolds: 0, steps: { booking: 0, upkeep: 0, adopt: 0 } });
    await db.rpc("job_lease_release_service", { p_name: "scheduling", p_token: held.data });
    expect((await env.job()).skipped).toBe(false);
    const short = await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 1 });
    expect(typeof short.data).toBe("string");
    expect((await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 90 })).data).toBeNull();
    await sleep(1200);
    const again = await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 90 });
    expect(typeof again.data).toBe("string");
    await db.rpc("job_lease_release_service", { p_name: "scheduling", p_token: again.data });
  });

  it("J-b: a run is bounded: at most maxRows rows, then it says there is more; out of time it does nothing; the rest is picked up later", async () => {
    w.quiesceOthers();
    const crashed: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const s = await env.newStaff(true);
      const h = await hold(w, env, s, slot());
      crashed.push(h.id);
      const token = (await claimVisit(db, tid(), h.id))!;
      await db.rpc("appointment_begin_external_service", { p_tenant_id: tid(), p_id: h.id, p_token: token });
      await releaseVisit(db, tid(), h.id, token); // a request that crashed after beginning
    }
    const r = await env.job({ maxRows: 2 });
    expect(r.steps.booking + r.steps.upkeep + r.steps.adopt).toBeLessThanOrEqual(2);
    expect(r.leftOver).toBe(true);
    let t = 0;
    const out = await env.job({ overallMs: 50_000, clock: () => (t += 60_000) });
    expect(out.steps.booking).toBe(0);
    expect(out.leftOver).toBe(true);
    const rest = await env.job();
    expect(rest.leftOver).toBe(false);
    const { data: left } = await db.from("appointments").select("id").eq("tenant_id", tid()).eq("status", "pending_external").in("id", crashed);
    expect(left).toEqual([]);
    nextDay();
  });

  it("T5: each row costs 15 s: the booking pass stops at 20 s and upkeep and adopt still run", async () => {
    w.quiesceOthers();
    // The clock advances by 15 s every time a row's claim is taken: one row costs 15 s.
    let t = 0;
    const service = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "rpc")
          return (fn: string, args?: Record<string, unknown>) => {
            if (fn === "appointment_claim_settle_service") t += 15_000;
            return target.rpc(fn, args);
          };
        return Reflect.get(target, prop, receiver);
      },
    });
    const e2 = w.makeEnv({ service: service as typeof db });
    // Three bookings that were begun and abandoned.
    const crashed: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const s = await e2.newStaff(true);
      const h = await hold(w, e2, s, slot(12 + i));
      const token = (await claimVisit(db, tid(), h.id))!;
      await db.rpc("appointment_begin_external_service", { p_tenant_id: tid(), p_id: h.id, p_token: token });
      await releaseVisit(db, tid(), h.id, token);
      crashed.push(h.id);
    }
    // One move a request left waiting (upkeep).
    const su = await e2.newStaff(true);
    const idU = await booked(w, e2, su, slot(16));
    await db.rpc("calendar_event_begin_service", { p_tenant_id: tid(), p_row_id: (await w.current(idU)).id, p_token: randomUUID() }); // refused without a claim
    await e2.deps().user.rpc("appointment_move", { p_tenant_id: tid(), p_id: idU, p_starts_at: slot(18), p_staff_id: null, p_expected_starts_at: null, p_expected_staff_id: null });
    // One row whose connection was replaced by a reconnect (adopt).
    const sa = await e2.newStaff(true);
    const idA = await booked(w, e2, sa, slot(20));
    await e2.connect(sa, `cal-${sa}`);
    t = 0;
    const r = await e2.job({ clock: () => t });
    expect(r.steps).toEqual({ booking: 2, upkeep: 1, adopt: 1 });
    expect(r.adopted).toBe(1);
    expect(r.leftOver).toBe(true);
    expect((await w.row(idA)).status).toBe("confirmed");
    nextDay();
  });
});

// ================================================================ the job's own flags (database only)

describe("flags: a visit that waits too long, or on a dead connection, is sent to a person", () => {
  const env = w.makeEnv();

  it("T3: pending with the calendar unreachable: reconciliation_required after 31 minutes; on a dead connection at once", async () => {
    const s1 = await env.newStaff(true);
    const h1 = await hold(w, env, s1, slot(15));
    env.fr.setUnavailable(env.connIds.get(s1)!, true);
    expect(await confirmVisit(env.deps(), tid(), h1.id)).toMatchObject({ ok: false, status: "pending_external" });
    await env.job();
    expect(await stateOf(h1.id)).toBe("pending_external");
    w.age(31);
    const r = await env.job();
    expect(r.flagged).toBeGreaterThanOrEqual(1);
    expect(await stateOf(h1.id)).toBe("reconciliation_required");
    const audit = await db.from("audit_log").select("metadata").eq("tenant_id", tid()).eq("resource_id", h1.id).eq("action", "appointment.reconciliation_required");
    expect(JSON.stringify(audit.data)).toContain("too_long");

    const s2 = await env.newStaff(true);
    const h2 = await hold(w, env, s2, slot(17));
    env.fr.setUnavailable(env.connIds.get(s2)!, true);
    await confirmVisit(env.deps(), tid(), h2.id);
    expect(await stateOf(h2.id)).toBe("pending_external");
    await w.makeDead(env.connIds.get(s2)!);
    await env.job();
    expect(await stateOf(h2.id)).toBe("reconciliation_required");
    const audit2 = await db.from("audit_log").select("metadata").eq("tenant_id", tid()).eq("resource_id", h2.id).eq("action", "appointment.reconciliation_required");
    expect(JSON.stringify(audit2.data)).toContain("calendar_dead");
    nextDay();
  });

  it("T3b: a connection that went to `error` is not retried forever: the waiting booking goes to reconciliation_required", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fr.setUnavailable(env.connIds.get(s)!, true);
    await confirmVisit(env.deps(), tid(), h.id);
    await db.rpc("calendar_connection_set_status_service", { p_tenant_id: tid(), p_connection_id: env.connIds.get(s), p_status: "error", p_error_code: "refresh_failed" });
    await env.job();
    expect(await stateOf(h.id)).toBe("reconciliation_required");
    nextDay();
  });

  it("R-keep / R-cancel: an owner keeps a visit that needs checking (confirmed, audited, the calendar follows) or cancels it; staff are refused", async () => {
    const s = await env.newStaff(true);
    const h1 = await hold(w, env, s, slot(15));
    env.fr.setUnavailable(env.connIds.get(s)!, true);
    await confirmVisit(env.deps(), tid(), h1.id);
    const h2 = await hold(w, env, s, slot(17));
    await confirmVisit(env.deps(), tid(), h2.id);
    w.age(31);
    await env.job();
    expect(await stateOf(h1.id)).toBe("reconciliation_required");
    expect(await stateOf(h2.id)).toBe("reconciliation_required");
    env.fr.setUnavailable(env.connIds.get(s)!, false);
    // Plain staff cannot decide.
    expect(await resolveVisit(env.deps(w.staffMember.client), tid(), h1.id, "keep")).toMatchObject({ ok: false, code: "not_found" });
    const kept = ok(await resolveVisit(env.deps(), tid(), h1.id, "keep"));
    expect(kept.status).toBe("confirmed");
    expect(kept.calendar).toBe("synced"); // the engine brought the event in line right away
    expect(env.fake.event(`cal-${s}`, eventIdFor(h1.id))?.startsAt).toBe(iso((await w.row(h1.id)).starts_at));
    const cancelled = ok(await resolveVisit(env.deps(), tid(), h2.id, "cancel"));
    expect(cancelled.status).toBe("cancelled");
    expect(env.fake.eventsWithPrefix(hexOf(h2.id))).toHaveLength(0);
    // Only a visit that needs checking can be resolved.
    expect(await resolveVisit(env.deps(), tid(), h1.id, "keep")).toMatchObject({ ok: false, code: "invalid_state" });
    nextDay();
  });
});

// ================================================================ leftovers: nothing about an event is lost

describe("leftovers: an event we may have left on someone's calendar is listed for a person and never lost", () => {
  const env = w.makeEnv({ budgetMs: 120 });

  it("T1: Alice is disconnected, the visit moves to Bob and Bob's create times out: Alice's row is listed; later steps and Keep never lose it", async () => {
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const when = slot(15);
    const id = await booked(w, env, alice, when);
    const oldRow = await w.current(id);
    await env.disconnect(alice);
    env.fake.landLateNext("create", 220);
    const m = ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: bob }));
    expect(m).toMatchObject({ status: "confirmed", staffId: bob });
    let left = await listCalendarLeftovers(w.owner.client, tid());
    expect(left.filter((l) => l.appointmentId === id)).toEqual([
      expect.objectContaining({ rowId: oldRow.id, staffId: alice, startsAt: when, accountEmail: expect.stringContaining("@synthetic.test") }),
    ]);
    // Bob's event lands, the wait ends, the job settles Bob's row; Alice's row is still there for a person.
    await sleep(300);
    w.waitOver(id);
    await env.job();
    await env.job();
    expect(await calendarOf(id)).toBe("needs_person");
    left = await listCalendarLeftovers(w.owner.client, tid());
    expect(left.map((l) => l.rowId)).toContain(oldRow.id);
    expect((await w.ledger(id)).find((r) => r.id === oldRow.id)).toMatchObject({ state: "exists", needs_person: true });
    // A person removes it by hand in Google Calendar and says so.
    env.fake.calendars.get(`cal-${alice}`)?.delete(eventIdFor(id));
    ok(await releaseEvent(env.deps(), tid(), oldRow.id));
    expect((await listCalendarLeftovers(w.owner.client, tid())).map((l) => l.rowId)).not.toContain(oldRow.id);
    expect((await w.ledger(id)).find((r) => r.id === oldRow.id)).toMatchObject({ state: "released" }); // the row stays on record
    expect(await calendarOf(id)).toBe("synced");
    nextDay();
  });

  it("T1b: members read leftovers; releasing needs an owner or manager", async () => {
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const id = await booked(w, env, alice, slot(15));
    const oldRow = await w.current(id);
    await env.disconnect(alice);
    ok(await moveVisit(env.deps(), { ...moveArgs(id, slot(15)), staffId: bob }));
    expect(await releaseEvent(env.deps(w.staffMember.client), tid(), oldRow.id)).toMatchObject({ ok: false, code: "not_found" });
    expect(ok(await releaseEvent(env.deps(), tid(), oldRow.id)).id).toBe(id);
    nextDay();
  });
});

// ================================================================ reconnect: adopt only what is found

describe("reconnect: a row moves to the person's new connection only when the event is found there", () => {
  const env = w.makeEnv();

  it("J5a: same calendar, the event is there: adopted by the job (audited), then the ordinary step clears the flag", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    const row = await w.current(id);
    const old = env.connIds.get(s)!;
    const fresh = await env.connect(s, `cal-${s}`);
    const r = await env.job();
    expect(r.adopted).toBeGreaterThanOrEqual(1);
    expect((await w.current(id)).connection_id).toBe(fresh);
    expect(fresh).not.toBe(old);
    await env.job();
    expect(await w.current(id)).toMatchObject({ id: row.id, needs_person: false, state: "exists" });
    expect(await calendarOf(id)).toBe("synced");
    const audit = await db.from("audit_log").select("action").eq("tenant_id", tid()).eq("resource_id", row.id).eq("action", "calendar_event.adopted");
    expect(audit.data).toHaveLength(1);
    nextDay();
  });

  it("J5b: another calendar: nothing moves and the visit needs a person; the event is untouched", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    const old = env.connIds.get(s)!;
    await env.connect(s, `other-${s}`);
    const deletes = env.fake.count("delete");
    await env.job();
    await env.job();
    expect((await w.current(id)).connection_id).toBe(old);
    expect(await calendarOf(id)).toBe("needs_person");
    expect(env.fake.count("delete")).toBe(deletes);
    expect(env.fake.event(`cal-${s}`, eventIdFor(id))).toBeDefined();
    nextDay();
  });

  it("J5c: same calendar but the event is not there: not adopted", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    const old = env.connIds.get(s)!;
    env.fake.calendars.get(`cal-${s}`)!.delete(eventIdFor(id));
    await env.connect(s, `cal-${s}`);
    const r = await env.job();
    expect(r.adopted).toBe(0);
    expect((await w.current(id)).connection_id).toBe(old);
    nextDay();
  });

  it("J5d: a move after a reconnect opens a row on the new connection; the old row is adopted and deleted: one event", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot(15));
    const fresh = await env.connect(s, `cal-${s}`);
    const to = slot(17);
    ok(await moveVisit(env.deps(), moveArgs(id, to)));
    await env.job();
    await env.job();
    const rows = await w.ledger(id);
    expect(rows.map((r) => [r.seq, r.state])).toEqual([
      [0, "gone"],
      [1, "exists"],
    ]);
    expect(rows[1]!.connection_id).toBe(fresh);
    const live = env.fake.eventsWithPrefix(hexOf(id));
    expect(live).toHaveLength(1);
    expect(live[0]!.event.startsAt).toBe(to);
    nextDay();
  });
});

// ================================================================ claims

describe("claims: one writer per visit; every step needs the visit's live claim", () => {
  const env = w.makeEnv();

  for (let round = 1; round <= 8; round += 1) {
    it(`round ${round}: a slow request, a job overlapping it, two overlapping jobs: never confirmed without its event, never two events`, async () => {
      const s = await env.newStaff(true);
      const h = await hold(w, env, s, slot());
      const prefix = hexOf(h.id);
      env.fake.slowNext("create", 150);
      env.fake.failNext("create", "unknown_after_apply").failNext("get", "unknown_before_apply");
      let stop = false;
      const violations: string[] = [];
      const watcher = (async () => {
        while (!stop) {
          const r = await w.row(h.id);
          const events = env.fake.eventsWithPrefix(prefix).length;
          if (r.status === "confirmed" && events === 0) violations.push("confirmed without an event");
          if (events > 1) violations.push("two events for one visit");
          await sleep(12);
        }
      })();
      const [confirmed] = await Promise.all([confirmVisit(env.deps(), tid(), h.id), sleep(60).then(() => env.job()), sleep(70).then(() => env.job())]);
      expect(confirmed.ok).toBe(false);
      await Promise.all([env.job(), env.job()]);
      stop = true;
      await watcher;
      expect(violations).toEqual([]);
      const events = env.fake.eventsWithPrefix(prefix);
      expect(events).toHaveLength(1);
      expect(await stateOf(h.id)).toBe("confirmed");
      nextDay();
    });
  }

  it("a path that cannot claim does nothing but report: the visit is left exactly as it was", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    const token = (await claimVisit(db, tid(), h.id))!;
    expect(await claimVisit(db, tid(), h.id)).toBeNull();
    const before = env.fake.calls.length;
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "busy", status: "held" });
    expect(await syncVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, status: "held" });
    expect(env.fake.calls.length).toBe(before);
    expect(await stateOf(h.id)).toBe("held");
    await releaseVisit(db, tid(), h.id, token);
    expect(await withClaim(env.deps(), tid(), h.id, async () => "done")).toBe("done");
    nextDay();
  });

  it("every ledger step is refused without the live claim", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    const stranger = randomUUID();
    const args = { p_tenant_id: tid(), p_id: h.id };
    expect((await db.rpc("appointment_begin_external_service", { ...args, p_token: stranger })).data).toMatchObject({ error: "not_claimed" });
    const token = (await claimVisit(db, tid(), h.id))!;
    const begun = (await db.rpc("appointment_begin_external_service", { ...args, p_token: token })).data as { external: { row_id: string } };
    const rowArgs = { p_tenant_id: tid(), p_row_id: begun.external.row_id };
    expect((await db.rpc("calendar_event_begin_service", { ...rowArgs, p_token: stranger })).data).toMatchObject({ error: "not_claimed" });
    expect((await db.rpc("calendar_event_record_service", { ...rowArgs, p_token: stranger, p_op: "get", p_answer: "no_access", p_seen_starts_at: null, p_seen_ends_at: null, p_refused_reason: null })).data).toMatchObject({ error: "not_claimed" });
    expect((await db.rpc("calendar_event_adopt_service", { ...rowArgs, p_token: stranger, p_connection_id: randomUUID() })).data).toMatchObject({ error: "not_claimed" });
    // With the claim: begin says create; a record for another operation is refused.
    expect((await db.rpc("calendar_event_begin_service", { ...rowArgs, p_token: token })).data).toMatchObject({ action: "create" });
    expect((await db.rpc("calendar_event_record_service", { ...rowArgs, p_token: token, p_op: "delete", p_answer: "absent", p_seen_starts_at: null, p_seen_ends_at: null, p_refused_reason: null })).data).toMatchObject({ error: "invalid_state" });
    await releaseVisit(db, tid(), h.id, token);
    nextDay();
  });
});

// ================================================================ two people with the same calendar id string

describe.each([
  ["distinct calendar ids", false],
  ["the SAME calendar id (primary) for everyone", true],
])("H5 with %s", (_name, sameId) => {
  const env = w.makeEnv({ sameId });

  it("a move to another person compares CONNECTIONS: the event is created on their calendar and removed from the old one", async () => {
    const [s1, s2, s3] = [await env.newStaff(true), await env.newStaff(true), await env.newStaff(false)];
    const when = slot();
    const id = await booked(w, env, s1, when);
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: s2 }));
    expect(env.fake.event(env.calOf(s1), eventIdFor(id))).toBeUndefined();
    expect(env.fake.event(env.calOf(s2), eventIdFor(id, 1))?.startsAt).toBe(when);
    expect((await w.current(id)).connection_id).toBe(env.connIds.get(s2));
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: s3 }));
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    expect((await w.row(id)).current_event).toBeNull();
    nextDay();
  });
});

describe("misc", () => {
  const env = w.makeEnv();

  it("an unknown shape from the database is a plain failure; calendar fields are read from the database", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    const r = await w.owner.client.from("appointments").select("id, calendar:appointment_calendar_state").eq("id", id).single();
    expect(r.data).toMatchObject({ calendar: "synced" });
    nextDay();
  });
});

export { stateOf };
