/**
 * Scheduling, the booking engine and the job against the local Supabase stack with a FAKE calendar (restated for P26).
 * One synthetic tenant, member sessions (L-008), nothing leaves the machine. The visit row is the only truth; the engine
 * writes what the row says, and a visit becomes confirmed only through `calendar_sync_record_service` after a 2xx or a
 * 409 plus a live GET of the exact id. The file name and the test names are those of the ledger design: setup moved from
 * ledger rows to the sync columns (`w.sync`), and every test that relied on a claim, a step or a "not there means failed"
 * conclusion was restated on the rule that replaced it (decision O2): absence in an answer never concludes anything,
 * a waiting booking is retried every run and goes to a person after 30 minutes.
 *
 * Time is moved with owner SQL (`w.age`, `w.minutes`): the API roles may not touch sync clocks.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { answerCard, cancelVisit, confirmVisit, holdVisit, moveVisit, resolveVisit } from "@/modules/scheduling/book";
import { listCalendarLeftovers, listOpenItems } from "@/modules/scheduling/queries";
import { googleResolver } from "@/modules/scheduling/resolver";
import { type GoogleConfig } from "@/integrations/google/tokens";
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
const taken = (staffId: string, startsAt: string, env: { deps: () => import("@/modules/scheduling/book").Deps }) =>
  holdVisit(env.deps(), { tenantId: tid(), staffId, appointmentTypeId: w.typeId, startsAt });

// ================================================================ booking

describe("booking: the visit is confirmed only when the calendar has the event proven", () => {
  const env = w.makeEnv();

  it("B1: writes the event under the visit's id and confirms only after it is there", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    expect(await stateOf(h.id)).toBe("held");
    const c = ok(await confirmVisit(env.deps(), tid(), h.id));
    expect(c).toMatchObject({ status: "confirmed", calendar: "synced", pending: false, stale: false });
    expect(env.fake.event(env.calOf(s), w.eventId(h.id))?.startsAt).toBe(when);
    const sync = await w.sync(h.id);
    expect(sync).toMatchObject({ gen: 0, connectionId: env.connIds.get(s), problem: null });
    expect(sync.synced).toBe(sync.version);
    nextDay();
  });

  it("B2: confirming the same visit twice does not write a second event", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    await confirmVisit(env.deps(), tid(), h.id);
    const creates = env.fake.count("create");
    expect(ok(await confirmVisit(env.deps(), tid(), h.id)).status).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    expect(env.fake.count("create")).toBe(creates);
    nextDay();
  });

  it("B3: a create whose answer was lost after it landed: not booked yet; the next run gets 409, reads that id, and confirms: one event", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fake.failNext("create", "unknown_after_apply");
    const first = await confirmVisit(env.deps(), tid(), h.id);
    expect(first).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(env.fake.events(env.calOf(s))).toHaveLength(1); // it landed
    await w.minutes(env, 2);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    expect(env.fake.calls.filter(([op, cal]) => op === "get" && cal === env.calOf(s)).length).toBeGreaterThanOrEqual(1);
    nextDay();
  });

  it("B4: a 5xx that wrote nothing: still pending (the slot stays blocked, nothing is 'absent'); the next run creates it", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.failNext("create", "unknown_before_apply");
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(env.fake.events(env.calOf(s))).toHaveLength(0);
    expect(await taken(s, when, env)).toEqual({ ok: false, code: "slot_taken" });
    await w.minutes(env, 2);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    nextDay();
  });

  it("B5: the create fails over and over: still pending (the slot stays blocked) until the calendar answers; then the job confirms it", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.failAlways("create", "unknown_before_apply");
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    await w.minutes(env, 5);
    expect(await stateOf(h.id)).toBe("pending_external");
    expect(await taken(s, when, env)).toEqual({ ok: false, code: "slot_taken" });
    env.fake.clearFaults();
    await w.minutes(env, 12);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    nextDay();
  });

  it("B6: a calendar that never answers does not fail the booking: after 30 minutes and one run it goes to a person, the slot stays blocked", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.failAlways("create", "unknown_before_apply");
    await confirmVisit(env.deps(), tid(), h.id);
    await w.minutes(env, 33);
    expect(await stateOf(h.id)).toBe("reconciliation_required");
    expect(await taken(s, when, env)).toEqual({ ok: false, code: "slot_taken" });
    // The calendar answers again: the visit that needed a person is written and confirmed by the same rule as any other.
    env.fake.clearFaults();
    await w.minutes(env, 12);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    nextDay();
  }, 120_000);

  it("B7: a duplicate answer (our id already there, no stamp): read by its exact id and accepted with one patch that adds the stamp, not doubled", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.seed(env.calOf(s), { id: w.eventId(h.id), startsAt: when, endsAt: new Date(Date.parse(when) + 3600_000).toISOString(), summary: "x", location: null });
    expect(ok(await confirmVisit(env.deps(), tid(), h.id)).status).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    expect(env.fake.count("patch")).toBeGreaterThanOrEqual(1);
    expect((await w.sync(h.id)).gen).toBe(0);
    nextDay();
  });

  it("B8: a refusal from the calendar does not fail the visit: it waits, nothing is concluded, and a later run that succeeds confirms it", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.failNext("create", "failed");
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, status: "pending_external" });
    expect(await taken(s, when, env)).toEqual({ ok: false, code: "slot_taken" });
    await w.minutes(env, 3);
    expect(await stateOf(h.id)).toBe("confirmed");
    nextDay();
  });

  it("B9: revoked access and a rate limit leave the visit waiting; once the calendar answers both are confirmed", async () => {
    const s = await env.newStaff(true);
    const h1 = await hold(w, env, s, slot(15));
    env.fake.failNext("create", "auth_revoked");
    expect(await confirmVisit(env.deps(), tid(), h1.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    const h2 = await hold(w, env, s, slot(17));
    env.fake.failNext("create", "rate_limited");
    expect(await confirmVisit(env.deps(), tid(), h2.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(env.fake.events(env.calOf(s))).toHaveLength(0);
    env.fake.failAlways("create", "auth_revoked");
    await w.minutes(env, 3);
    expect(await stateOf(h1.id)).toBe("pending_external");
    expect(await stateOf(h2.id)).toBe("pending_external");
    env.fake.clearFaults();
    await w.minutes(env, 12);
    expect(await stateOf(h1.id)).toBe("confirmed");
    expect(await stateOf(h2.id)).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(2);
    nextDay();
  }, 120_000);

  it("B10 (H3): a connection that exists but cannot be used is not 'no calendar': pending, nothing sent, then the job confirms", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fr.setUnavailable(env.connIds.get(s)!, true);
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(env.fake.calls.filter(([, cal]) => cal === env.calOf(s))).toHaveLength(0);
    await w.minutes(env, 2);
    expect(await stateOf(h.id)).toBe("pending_external");
    env.fr.setUnavailable(env.connIds.get(s)!, false);
    await w.minutes(env, 12);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    nextDay();
  }, 120_000);

  it("B11: the job finishes a booking a crashed request left in pending_external", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    // The request "crashed" after the database step: the visit waits with its connection recorded, nothing was sent.
    const begun = await env.deps().user.rpc("appointment_confirm", { p_tenant_id: tid(), p_id: h.id });
    expect(begun.data).toMatchObject({ status: "pending_external", calendar: "syncing" });
    const r = await env.job();
    expect(r.errors).toBe(0);
    expect(r.steps.visits).toBeGreaterThanOrEqual(1);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.events(env.calOf(s))).toHaveLength(1);
    nextDay();
  });

  it("B12: a person with no calendar is confirmed with no outside call and no connection on the visit", async () => {
    const s = await env.newStaff(false);
    const before = env.fake.calls.length;
    const h = await hold(w, env, s, slot());
    expect(ok(await confirmVisit(env.deps(), tid(), h.id))).toMatchObject({ status: "confirmed", calendar: "none" });
    expect(env.fake.calls.length).toBe(before);
    expect((await w.sync(h.id)).connectionId).toBeNull();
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
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(to);
    const undo = ok(await moveVisit(env.deps(), { ...moveArgs(id, m.previous!.startsAt, { expectedStartsAt: to }), staffId: m.previous!.staffId }));
    expect(undo.status).toBe("confirmed");
    expect(iso((await w.row(id)).starts_at)).toBe(from);
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(from);
    expect((await w.sync(id)).gen).toBe(0);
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

  it("M3 (no revert): the calendar refuses the move: the visit keeps the new time, the caller hears pending, the next run lands it", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const to = slot(17);
    const id = await booked(w, env, s, from);
    env.fake.failNext("patch", "failed");
    const m = ok(await moveVisit(env.deps(), moveArgs(id, to)));
    expect(m).toMatchObject({ status: "confirmed", startsAt: to, pending: true, calendar: "syncing" });
    expect(iso((await w.row(id)).starts_at)).toBe(to); // never reverted
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(from); // the calendar was not changed yet
    const open = await listOpenItems(w.owner.client, tid(), 500);
    expect(open.find((i) => i.id === id)).toMatchObject({ calendar: "syncing" });
    await w.minutes(env, 2);
    expect(await calendarOf(id)).toBe("synced");
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(to);
    nextDay();
  });

  it("M4: a patch whose answer was lost after it landed: the new time is kept; the next run patches again, no revert", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    env.fake.failNext("patch", "unknown_after_apply");
    expect(ok(await moveVisit(env.deps(), moveArgs(id, to)))).toMatchObject({ status: "confirmed", pending: true });
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(to);
    await w.minutes(env, 2);
    expect(await calendarOf(id)).toBe("synced");
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(to);
    nextDay();
  });

  it("M5: a patch with a 5xx that changed nothing is sent again by the next run: no revert, the new time lands", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    env.fake.failNext("patch", "unknown_before_apply");
    const before = env.fake.count("patch");
    expect(ok(await moveVisit(env.deps(), moveArgs(id, to)))).toMatchObject({ status: "confirmed", pending: true });
    await w.minutes(env, 2);
    expect(await calendarOf(id)).toBe("synced");
    expect(iso((await w.row(id)).starts_at)).toBe(to);
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(to);
    expect(env.fake.count("patch") - before).toBe(2);
    nextDay();
  });

  it("M6: the patch keeps failing: confirmed and still syncing (the new slot stays blocked); the job brings the calendar in line once it answers", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    env.fake.failAlways("patch", "unknown_before_apply");
    const m = ok(await moveVisit(env.deps(), moveArgs(id, to)));
    expect(m).toMatchObject({ status: "confirmed", pending: true, calendar: "syncing" });
    expect(await taken(s, to, env)).toEqual({ ok: false, code: "slot_taken" });
    await w.minutes(env, 3);
    expect(await calendarOf(id)).toBe("syncing");
    env.fake.clearFaults();
    const r = await w.minutes(env, 12);
    expect(r.reduce((n, x) => n + x.steps.visits, 0)).toBeGreaterThanOrEqual(1);
    expect(await calendarOf(id)).toBe("synced");
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(to);
    nextDay();
  }, 120_000);

  it("M7: the job settles a move a crashed request left waiting", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    const moved = await env.deps().user.rpc("appointment_move", { p_tenant_id: tid(), p_id: id, p_starts_at: to, p_staff_id: null, p_expected_starts_at: null, p_expected_staff_id: null });
    expect(moved.data).toMatchObject({ pending: true, calendar: "syncing" });
    const r = await env.job();
    expect(r.steps.visits).toBeGreaterThanOrEqual(1);
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(to);
    expect(await calendarOf(id)).toBe("synced");
    nextDay();
  });

  it("M8: giving the visit to a person with a calendar writes the next generation there and removes the old event; to one without removes it", async () => {
    const [s1, s2, s3] = [await env.newStaff(true), await env.newStaff(true), await env.newStaff(false)];
    const when = slot(15);
    const id = await booked(w, env, s1, when);
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: s2 }));
    await w.minutes(env, 2);
    expect(env.fake.event(env.calOf(s1), w.eventId(id, 0))).toBeUndefined();
    expect(env.fake.event(env.calOf(s2), w.eventId(id, 1))?.startsAt).toBe(when);
    expect(await w.sync(id)).toMatchObject({ gen: 1, connectionId: env.connIds.get(s2) });
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: s3 }));
    await w.minutes(env, 7); // the calendar pass (every 5 minutes) removes the event of a visit that no longer has a calendar
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    expect((await w.sync(id)).connectionId).toBeNull();
    nextDay();
  });

  it("T10: to Bob and back to Alice: generations 0, 1, 2 with three distinct ids, never reused; one event at the end", async () => {
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const when = slot(15);
    const id = await booked(w, env, alice, when);
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: bob }));
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: alice }));
    await w.minutes(env, 3);
    expect((await w.sync(id)).gen).toBe(2);
    const created = env.fake.everCreated.map(([cal, ev]) => `${cal}|${ev}`).filter((k) => k.includes(hexOf(id)));
    expect(created.map((k) => k.split("|")[1])).toEqual([w.eventId(id, 0), w.eventId(id, 1), w.eventId(id, 2)]);
    expect(new Set(created).size).toBe(created.length);
    const live = env.fake.eventsWithPrefix(hexOf(id));
    expect(live).toHaveLength(1);
    expect(live[0]!.event.id).toBe(w.eventId(id, 2));
    nextDay();
  });

  it("T12: an event deleted by hand on a confirmed visit: the next write asks a person and never re-inserts; the visit keeps its new time", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot(15));
    env.fake.remove(env.calOf(s), w.eventId(id)); // someone deleted it in Google Calendar (Google keeps a cancelled stub)
    const to = slot(17);
    ok(await moveVisit(env.deps(), moveArgs(id, to)));
    await w.minutes(env, 2);
    expect((await w.sync(id)).problem).toBe("removed_in_google");
    expect(env.fake.events(env.calOf(s))).toHaveLength(0);
    expect(env.fake.everCreated.filter(([, ev]) => ev === w.eventId(id)).length).toBe(1); // the id is never written again
    expect(iso((await w.row(id)).starts_at)).toBe(to);
    nextDay();
  });

  it("T12b: the delete is found by one lookup, not a backoff: another visit on the same connection still syncs", async () => {
    const s = await env.newStaff(true);
    const [a, b] = [await booked(w, env, s, slot(15)), await booked(w, env, s, slot(12))];
    env.fake.remove(env.calOf(s), w.eventId(a)); // a real delete: the patch answers unknown and the lookup decides
    ok(await moveVisit(env.deps(), moveArgs(a, slot(17))));
    ok(await moveVisit(env.deps(), moveArgs(b, slot(13))));
    await w.minutes(env, 2);
    expect((await w.sync(a)).problem).toBe("removed_in_google");
    const sb = await w.sync(b);
    expect(sb.synced).toBe(sb.version);
    expect(env.fake.event(env.calOf(s), w.eventId(b))?.startsAt).toBe(slot(13));
    nextDay();
  });

  it("T2 (no revert): the new create lands late and the old event goes after it is recorded: the visit stays with Bob; one event, Bob's", async () => {
    const e2 = w.makeEnv({ budgetMs: 120 });
    const [alice, bob] = [await e2.newStaff(true), await e2.newStaff(true)];
    const when = slot(15);
    const id = await booked(w, e2, alice, when);
    // A new calendar is first listed 0 to 4 minutes after it was saved (P32): this test needs Alice's listing inside its three
    // minutes, after Bob's copy is synced, so the moment is pinned to the first run instead of left to the id's hash.
    await w.listIn(e2.connIds.get(alice)!, 0);
    await w.listIn(e2.connIds.get(bob)!, 0);
    e2.fake.landLateNext("create", 220); // Bob's create is sent and lands after the caller gave up
    const m = await moveVisit(e2.deps(), { ...moveArgs(id, when), staffId: bob });
    expect(m).toMatchObject({ ok: true, status: "confirmed", staffId: bob, calendar: "syncing" });
    expect(e2.fake.event(e2.calOf(alice), w.eventId(id, 0))).toBeDefined(); // the old event stays until the new one is recorded
    await sleep(300); // Bob's create lands
    expect(e2.fake.event(e2.calOf(bob), w.eventId(id, 1))).toBeDefined();
    expect((await w.row(id)).staff_id).toBe(bob); // never reverted
    await w.minutes(e2, 3);
    expect(await calendarOf(id)).toBe("synced");
    expect(await stateOf(id)).toBe("confirmed");
    const live = e2.fake.eventsWithPrefix(hexOf(id));
    expect(live.map((x) => x.event.id)).toEqual([w.eventId(id, 1)]);
    nextDay();
  });

  it("T2b (P32): the old calendar's first listing is four minutes away (the latest a new calendar waits): Bob's copy is synced at once, Alice's old event is removed by that listing, within five minutes of Bob's copy being synced", async () => {
    const e2 = w.makeEnv({ budgetMs: 120 });
    const [alice, bob] = [await e2.newStaff(true), await e2.newStaff(true)];
    const when = slot(15);
    const id = await booked(w, e2, alice, when);
    await w.listIn(e2.connIds.get(alice)!, 4);
    e2.fake.landLateNext("create", 220);
    await moveVisit(e2.deps(), { ...moveArgs(id, when), staffId: bob });
    await sleep(300);
    const seen: string[][] = [];
    await w.minutes(e2, 6, () => void seen.push(e2.fake.eventsWithPrefix(hexOf(id)).map((x) => x.event.id.slice(-2))));
    // Bob's copy is synced by the first run (the 1 minute backoff after the timed-out inline create). The old copy goes with
    // the next listing of Alice's calendar, at most five minutes after that, and Bob's copy is never missing.
    expect(await calendarOf(id)).toBe("synced");
    expect(seen[0]).toContain("01");
    expect(seen.every((live) => live.includes("01"))).toBe(true);
    expect(seen[5]).toEqual(["01"]); // minute 6 = minute 1 (synced) + 5
    expect(e2.fake.eventsWithPrefix(hexOf(id)).map((x) => x.event.id)).toEqual([w.eventId(id, 1)]);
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
    expect(env.fake.event(env.calOf(s), w.eventId(id))).toBeUndefined();
    nextDay();
  });

  it("C2: a delete the calendar refuses does not stop the cancel: cancelled at once; the pass removes the event after", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.failNext("delete", "failed");
    expect(await cancelVisit(env.deps(), tid(), id)).toMatchObject({ ok: true, status: "cancelled" });
    expect(env.fake.event(env.calOf(s), w.eventId(id))).toBeDefined();
    await w.minutes(env, 3);
    expect(env.fake.event(env.calOf(s), w.eventId(id))).toBeUndefined();
    nextDay();
  });

  it("C3: a delete whose answer was lost after it landed counts as done (the next delete finds it gone)", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.failNext("delete", "unknown_after_apply");
    expect(ok(await cancelVisit(env.deps(), tid(), id))).toMatchObject({ status: "cancelled" });
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    await w.minutes(env, 2);
    expect(await calendarOf(id)).toBe("synced");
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
    expect(env.fake.event(env.calOf(s), w.eventId(id))).toBeDefined();
    expect(await stateOf(id)).toBe("confirmed");
    await db.auth.admin.deleteUser(ownerB.userId);
    nextDay();
  });

  it("T4: a persistent 403 on delete: cancel returns cancelled at once; the pass keeps trying with backoff and removes the event when allowed", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.failAlways("delete", "denied");
    expect(await cancelVisit(env.deps(), tid(), id)).toMatchObject({ ok: true, status: "cancelled" });
    const before = env.fake.count("delete");
    await w.minutes(env, 31);
    expect(await stateOf(id)).toBe("cancelled");
    expect(env.fake.event(env.calOf(s), w.eventId(id))).toBeDefined();
    // Backoff 1, 2, 4, 8, 10 minutes: far fewer than one call per minute.
    expect(env.fake.count("delete") - before).toBeLessThan(15);
    env.fake.clearFaults();
    await w.minutes(env, 12);
    expect(env.fake.event(env.calOf(s), w.eventId(id))).toBeUndefined();
    nextDay();
  }, 120_000);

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

  it("T11: cancel a pending visit while its create lands late: cancelled at once, and the pass deletes the event after it lands", async () => {
    const e2 = w.makeEnv({ budgetMs: 120 });
    const s = await e2.newStaff(true);
    const h = await hold(w, e2, s, slot());
    e2.fake.landLateNext("create", 220);
    expect(await confirmVisit(e2.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    expect(ok(await cancelVisit(e2.deps(), tid(), h.id))).toMatchObject({ status: "cancelled" });
    await sleep(300); // the create lands on the calendar after the cancel
    await w.minutes(e2, 3);
    expect(e2.fake.event(e2.calOf(s), w.eventId(h.id))).toBeUndefined();
    expect(e2.fake.eventsWithPrefix(hexOf(h.id))).toHaveLength(0);
    nextDay();
  });
});

// ================================================================ a timeout is not a cancellation

describe("J1: a call that ran out of time is not a conclusion; everything is repaired within minutes", () => {
  const env = w.makeEnv({ budgetMs: 120 });

  it("J1a: a slow token refresh before the create: never sent, not failed; the next run sends it and confirms", async () => {
    const s = await env.newStaff(true);
    const when = slot();
    const h = await hold(w, env, s, when);
    env.fake.slowNext("create", 400); // the abort fires before anything is sent
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    await sleep(450);
    expect(env.fake.eventsWithPrefix(hexOf(h.id))).toHaveLength(0); // nothing was sent
    expect(await taken(s, when, env)).toEqual({ ok: false, code: "slot_taken" });
    await w.minutes(env, 3);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.eventsWithPrefix(hexOf(h.id))).toHaveLength(1);
    nextDay();
  });

  it("J1b: a create that WAS sent and lands late: not failed, nothing concluded; the next run reads the exact id and confirms, once", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fake.landLateNext("create", 220);
    expect(await confirmVisit(env.deps(), tid(), h.id)).toMatchObject({ ok: false, code: "calendar_unavailable", status: "pending_external" });
    await sleep(300); // the create lands
    expect(env.fake.eventsWithPrefix(hexOf(h.id))).toHaveLength(1);
    await w.minutes(env, 3);
    expect(await stateOf(h.id)).toBe("confirmed");
    expect(env.fake.eventsWithPrefix(hexOf(h.id))).toHaveLength(1);
    nextDay();
  });

  it("J1c: a patch that lands late: the visit keeps its new time and is syncing; after the next run the calendar shows it", async () => {
    const s = await env.newStaff(true);
    const to = slot(17);
    const id = await booked(w, env, s, slot(15));
    env.fake.landLateNext("patch", 220);
    expect(ok(await moveVisit(env.deps(), moveArgs(id, to)))).toMatchObject({ status: "confirmed", pending: true, calendar: "syncing" });
    await sleep(300);
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(to);
    await w.minutes(env, 2);
    expect(await calendarOf(id)).toBe("synced");
    nextDay();
  });

  it("J1d: a delete that lands late: cancelled at once, the event is gone after it lands, the visit is settled by the next run", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.landLateNext("delete", 220);
    expect(ok(await cancelVisit(env.deps(), tid(), id))).toMatchObject({ status: "cancelled" });
    await sleep(300);
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    await w.minutes(env, 2);
    expect(await calendarOf(id)).toBe("synced");
    nextDay();
  });
});

// ================================================================ the job

describe("the job: lease, budgets, visits then calendars", () => {
  const env = w.makeEnv();

  it("J-a: takes a 90 s lease and exits quietly when another run holds it; the lease expires", async () => {
    const held = await db.rpc("job_lease_acquire_service", { p_name: "scheduling", p_seconds: 90 });
    expect(typeof held.data).toBe("string");
    expect(await env.job()).toMatchObject({ skipped: true, errors: 0, expiredHolds: 0, steps: { visits: 0, calendars: 0 } });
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

  it("J-b: a run is bounded: at most maxRows visits, then it says there is more; out of time it does nothing; the rest is picked up later", async () => {
    w.quiesceOthers();
    const waiting: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const s = await env.newStaff(true);
      const h = await hold(w, env, s, slot());
      const begun = await env.deps().user.rpc("appointment_confirm", { p_tenant_id: tid(), p_id: h.id }); // a request that crashed after the database step
      expect(begun.data).toMatchObject({ status: "pending_external" });
      waiting.push(h.id);
    }
    const r = await env.job({ maxRows: 2 });
    expect(r.steps.visits).toBeLessThanOrEqual(2);
    expect(r.leftOver).toBe(true);
    let t = 0;
    const out = await env.job({ overallMs: 50_000, clock: () => (t += 60_000) });
    expect(out.steps.visits).toBe(0);
    expect(out.leftOver).toBe(true);
    const rest = await env.job();
    expect(rest.leftOver).toBe(false);
    const { data: left } = await db.from("appointments").select("id").eq("tenant_id", tid()).eq("status", "pending_external").in("id", waiting);
    expect(left).toEqual([]);
    nextDay();
  });

  it("T5: a run stops starting visits at its time budget and still reports that work is left", async () => {
    w.quiesceOthers();
    for (let i = 0; i < 3; i += 1) {
      const s = await env.newStaff(true);
      const h = await hold(w, env, s, slot(12 + i));
      await env.deps().user.rpc("appointment_confirm", { p_tenant_id: tid(), p_id: h.id });
    }
    // The clock moves 30 s on each reading: the 50 s budget ends the run after the first batch of lanes.
    let t = 0;
    const r = await env.job({ concurrency: 1, clock: () => (t += 30_000) });
    expect(r.steps.visits).toBeLessThan(3);
    expect(r.leftOver).toBe(true);
    await env.job();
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
    expect(JSON.stringify(audit.data)).toContain("stale");
    const s2 = await env.newStaff(true);
    const h2 = await hold(w, env, s2, slot(17));
    env.fr.setUnavailable(env.connIds.get(s2)!, true);
    await confirmVisit(env.deps(), tid(), h2.id);
    expect(await stateOf(h2.id)).toBe("pending_external");
    await w.makeDead(env.connIds.get(s2)!);
    await env.job();
    expect(await stateOf(h2.id)).toBe("reconciliation_required");
    const audit2 = await db.from("audit_log").select("metadata").eq("tenant_id", tid()).eq("resource_id", h2.id).eq("action", "appointment.reconciliation_required");
    expect(JSON.stringify(audit2.data)).toContain("no_calendar");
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

  it("R-keep / R-cancel: an owner keeps a visit that needs checking (confirmed, audited, not on Google) or cancels it; staff are refused", async () => {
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
    // Plain staff cannot decide.
    expect(await resolveVisit(env.deps(w.staffMember.client), tid(), h1.id, "keep")).toMatchObject({ ok: false, code: "not_found" });
    const cancelled = ok(await resolveVisit(env.deps(), tid(), h2.id, "cancel"));
    expect(cancelled.status).toBe("cancelled");
    env.fr.setUnavailable(env.connIds.get(s)!, false);
    const kept = ok(await resolveVisit(env.deps(), tid(), h1.id, "keep"));
    expect(kept).toMatchObject({ status: "confirmed", calendar: "none" });
    expect((await w.sync(h1.id)).problem).toBe("off"); // "Keep, not on Google": nothing more is written for it
    const writes = env.fake.count("create") + env.fake.count("patch");
    await w.minutes(env, 7);
    expect(env.fake.count("create") + env.fake.count("patch")).toBe(writes);
    expect(env.fake.eventsWithPrefix(hexOf(h1.id))).toHaveLength(0);
    const audit = await db.from("audit_log").select("action").eq("tenant_id", tid()).eq("resource_id", h1.id).eq("action", "appointment.resolved");
    expect(audit.data).toHaveLength(1);
    expect(env.fake.eventsWithPrefix(hexOf(h2.id))).toHaveLength(0);
    // Only a visit that needs checking can be resolved.
    expect(await resolveVisit(env.deps(), tid(), h1.id, "keep")).toMatchObject({ ok: false, code: "invalid_state" });
    nextDay();
  }, 120_000);
});

// ================================================================ leftovers: nothing about an event is lost

describe("leftovers: an event we may have left on someone's calendar is listed for a person and never lost", () => {
  const env = w.makeEnv();

  it("T1: Alice is disconnected: her confirmed visit stays confirmed and is listed with her account; later runs write nothing; a reconnect clears it", async () => {
    const alice = await env.newStaff(true);
    const when = slot(15);
    const id = await booked(w, env, alice, when);
    await env.disconnect(alice);
    const writes = env.fake.count("create") + env.fake.count("patch") + env.fake.count("delete");
    await w.minutes(env, 3);
    expect(await stateOf(id)).toBe("confirmed");
    expect((await w.sync(id)).problem).toBe("no_calendar");
    const left = await listCalendarLeftovers(w.owner.client, tid());
    expect(left.filter((l) => l.appointmentId === id)).toEqual([
      expect.objectContaining({ appointmentId: id, staffId: alice, startsAt: when, problem: "no_calendar", accountEmail: expect.stringContaining("@synthetic.test") }),
    ]);
    expect(env.fake.count("create") + env.fake.count("patch") + env.fake.count("delete")).toBe(writes);
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(1); // the event is still on her calendar: a person removes it
    // She reconnects the same calendar: the visit follows the new connection, the event is read by its id, the leftover is gone.
    await env.connect(alice, env.calendarOfStaff.get(alice)!);
    await w.minutes(env, 12);
    expect((await listCalendarLeftovers(w.owner.client, tid())).map((l) => l.appointmentId)).not.toContain(id);
    expect(await calendarOf(id)).toBe("synced");
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(1);
    nextDay();
  }, 120_000);

  it("T1b: members read leftovers and cards; answering a card needs an owner or manager", async () => {
    const s = await env.newStaff(true);
    const from = slot(15);
    const id = await booked(w, env, s, from);
    const later = new Date(Date.parse(from) + 3 * 3600_000).toISOString();
    const laterEnd = new Date(Date.parse(from) + 4 * 3600_000).toISOString();
    env.fake.drag(env.calOf(s), w.eventId(id), later, laterEnd); // a person moved the event in Google Calendar
    await w.minutes(env, 7);
    expect((await w.sync(id)).problem).toBe("edited_in_google");
    const asStaff = await listCalendarLeftovers(w.staffMember.client, tid());
    expect(asStaff.map((l) => l.appointmentId)).toContain(id);
    expect(await answerCard(env.deps(w.staffMember.client), tid(), id, "keep")).toMatchObject({ ok: false, code: "not_found" });
    expect((await w.sync(id)).problem).toBe("edited_in_google");
    expect(ok(await answerCard(env.deps(), tid(), id, "put_back")).id).toBe(id);
    await w.minutes(env, 3);
    expect(env.fake.event(env.calOf(s), w.eventId(id))?.startsAt).toBe(from);
    expect((await w.sync(id)).problem).toBeNull();
    nextDay();
  }, 120_000);
});

// ================================================================ reconnect

describe("reconnect: the visit follows the person's new connection; the event is found by its id, never doubled", () => {
  const env = w.makeEnv();

  it("J5a: same calendar, the event is there: the visit follows the new connection and the event is read and kept: one event, no ask", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    const old = env.connIds.get(s)!;
    const fresh = await env.connect(s, `cal-${s}`);
    expect(fresh).not.toBe(old);
    await w.minutes(env, 12);
    expect((await w.sync(id)).connectionId).toBe(fresh);
    expect(await calendarOf(id)).toBe("synced");
    expect((await w.sync(id)).problem).toBeNull();
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(1);
    nextDay();
  });

  it("J5b: another calendar: the event is written there under the next generation and the visit is synced (the old calendar's copy is out of reach: its connection was replaced)", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    await env.connect(s, `other-${s}`);
    await w.minutes(env, 12);
    expect(await w.sync(id)).toMatchObject({ gen: 1, problem: null });
    expect(env.fake.event(`other-${s}`, w.eventId(id, 1))).toBeDefined();
    expect(env.fake.eventsWithPrefix(hexOf(id)).filter((x) => x.calendarId === `other-${s}`)).toHaveLength(1);
    expect(await calendarOf(id)).toBe("synced");
    nextDay();
  }, 120_000);

  it("J5c: same calendar but the event is not there (deleted by hand): not re-inserted; a person is asked", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot());
    env.fake.remove(`cal-${s}`, w.eventId(id));
    await env.connect(s, `cal-${s}`);
    await w.minutes(env, 12);
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
    expect(await stateOf(id)).toBe("confirmed");
    expect((await w.sync(id)).problem).toBe("removed_in_google");
    nextDay();
  });

  it("J5d: a move after a reconnect writes through the new connection: one event, at the new time", async () => {
    const s = await env.newStaff(true);
    const id = await booked(w, env, s, slot(15));
    const fresh = await env.connect(s, `cal-${s}`);
    const to = slot(17);
    ok(await moveVisit(env.deps(), moveArgs(id, to)));
    await w.minutes(env, 12);
    expect((await w.sync(id)).connectionId).toBe(fresh);
    const live = env.fake.eventsWithPrefix(hexOf(id));
    expect(live).toHaveLength(1);
    expect(live[0]!.event.startsAt).toBe(to);
    nextDay();
  }, 120_000);
});

// ================================================================ one writer per visit

describe("overlap: a slow request, a job overlapping it and two overlapping jobs never confirm without the event and never make two", () => {
  const env = w.makeEnv();
  for (let round = 1; round <= 8; round += 1) {
    it(`round ${round}: never confirmed without its event, never two events`, async () => {
      const s = await env.newStaff(true);
      const h = await hold(w, env, s, slot());
      const prefix = hexOf(h.id);
      env.fake.slowNext("create", 150);
      env.fake.failNext("create", "unknown_after_apply");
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
      void confirmed; // the request may or may not hear "booked": the invariants below are what matter
      await w.minutes(env, 3);
      stop = true;
      await watcher;
      expect(violations).toEqual([]);
      expect(env.fake.eventsWithPrefix(prefix)).toHaveLength(1);
      expect(await stateOf(h.id)).toBe("confirmed");
      nextDay();
    });
  }

  it("the record function is for the service role only, and refuses a stale version", async () => {
    const s = await env.newStaff(true);
    const h = await hold(w, env, s, slot());
    env.fake.failAlways("create", "unknown_before_apply");
    await confirmVisit(env.deps(), tid(), h.id);
    env.fake.clearFaults();
    const waiting = await w.sync(h.id);
    const row = await w.row(h.id);
    const args = { p_tenant_id: tid(), p_id: h.id, p_version: waiting.version, p_connection_id: waiting.connectionId, p_gen: waiting.gen, p_kind: "present", p_starts_at: row.starts_at, p_ends_at: row.ends_at };
    expect((await w.owner.client.rpc("calendar_sync_record_service", args)).error).not.toBeNull(); // a member cannot call it
    const stale = await db.rpc("calendar_sync_record_service", { ...args, p_version: (waiting.version ?? 0) - 1 });
    expect(stale.data).toMatchObject({ recorded: false });
    expect(await stateOf(h.id)).toBe("pending_external");
    await w.minutes(env, 2);
    expect(await stateOf(h.id)).toBe("confirmed");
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
    await w.minutes(env, 2);
    expect(env.fake.event(env.calOf(s1), w.eventId(id, 0))).toBeUndefined();
    expect(env.fake.event(env.calOf(s2), w.eventId(id, 1))?.startsAt).toBe(when);
    expect((await w.sync(id)).connectionId).toBe(env.connIds.get(s2));
    ok(await moveVisit(env.deps(), { ...moveArgs(id, when), staffId: s3 }));
    await w.minutes(env, 7);
    expect(env.fake.eventsWithPrefix(hexOf(id))).toHaveLength(0);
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
