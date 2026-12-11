import { describe, expect, it } from "vitest";
import { FakeCalendar } from "../support/fake-calendar";
import {
  checkBegin,
  checkDrain,
  checkEvery,
  checkInv1,
  checkInv2,
  checkInv6,
  checkInv8,
  checkInv9,
  checkInv10,
  checkPresentLate,
  checkStatusFlow,
  deadByUnavailability,
  EDGES_CANCEL,
  EDGES_CONFIRM,
  EDGES_JOB,
  EDGES_NONE,
  isConverged,
  releaseShouldSucceed,
  type ConnRow,
  type Evidence,
  type RowX,
  type Snap,
  type StepCtx,
  type VisitRow,
} from "../support/model-invariants";

/**
 * Proves the checkers of the S2 model test flag the named histories and accept a correct state. They are pure, so they
 * run here (no database). If one of these fails the model test could pass on a broken engine or reject a good one.
 */

const NOW = Date.parse("2030-06-01T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const START = iso(NOW + 2 * 86_400_000);
const END = iso(NOW + 2 * 86_400_000 + 3_600_000);
const V = "11111111-1111-1111-1111-111111111111";
const EVT = `${V.replaceAll("-", "")}00`; // starts with the visit hex id, like the engine event ids
const CAL = "cal-s1";

const visit = (over: Partial<VisitRow> = {}): VisitRow => ({
  id: V,
  staff_id: "s1",
  status: "confirmed",
  starts_at: START,
  ends_at: END,
  hold_expires_at: null,
  finished_at: null,
  current_event: "r1",
  ...over,
});
const row = (over: Partial<RowX> = {}): RowX => ({
  id: "r1",
  appointment_id: V,
  seq: 1,
  connection_id: "c1",
  calendar_id: CAL,
  event_id: EVT,
  state: "exists",
  gone_reason: null,
  seen_starts_at: START,
  seen_ends_at: END,
  sent_at: iso(NOW - 1000),
  check_after: null,
  unsettled_since: null,
  needs_person: false,
  step_op: null,
  ...over,
});
const conn = (over: Partial<ConnRow> = {}): ConnRow => ({ id: "c1", staff_id: "s1", status: "connected", unavailable_since: null, unavailable_count: 0, ...over });
const snap = (over: Partial<Snap> = {}): Snap => ({ visits: [visit()], rows: [row()], conns: [conn()], claims: [], calendar: new Map([[V, "synced"]]), nowMs: NOW, ...over });
const ctx = (over: Partial<StepCtx> = {}): StepCtx => ({ shiftMs: 0, nowMs: NOW, noAccessCreate: new Set(), definiteWrite: new Set(), getAnswered: new Set(), ...over });
const evidence = (over: Partial<Evidence> = {}): Evidence => ({ createsHandedOut: new Map(), noAccessCreates: new Map(), ...over });

const fakeWith = (events: Array<[string, string]> = []) => {
  const fake = new FakeCalendar();
  for (const [cal, id] of events) fake.seed(cal, { id, startsAt: START, endsAt: END, summary: "Visit", location: null });
  return fake;
};

describe("a correct state passes every check", () => {
  it("one confirmed visit, a converged row, the event on the calendar", () => {
    const s = snap();
    const fake = fakeWith([[CAL, EVT]]);
    expect(isConverged(s.visits[0]!, s.rows[0]!)).toBe(true);
    expect(checkInv1(s, fake)).toEqual([]);
    expect(checkEvery(s, s, fake, [{ id: V, staffId: "s1", startMs: Date.parse(START), endMs: Date.parse(END) }], ctx(), evidence(), new Map())).toEqual([]);
    expect(checkDrain(s, fake, { editedRows: new Set(), nullOk: new Set() })).toEqual([]);
  });
});

describe("F1: a row becomes gone/absent while a late create may still land (INV-8)", () => {
  it("is flagged on the step after a lookup answered absent", () => {
    const fake = new FakeCalendar();
    fake.pending.push({ op: "create", calendarId: CAL, eventId: EVT, event: { startsAt: START, endsAt: END, summary: "Visit", location: null }, deadlineMs: NOW + 100_000, seq: 1 });
    const before = snap({ visits: [visit({ status: "pending_external" })], rows: [row({ state: "unknown", seen_starts_at: null, seen_ends_at: null })] });
    const after = snap({ visits: [visit({ status: "pending_external" })], rows: [row({ state: "gone", gone_reason: "absent", seen_starts_at: null, seen_ends_at: null })] });
    const found = checkInv8(before, after, fake);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^INV-8/);
  });

  it("is fine once the late write has landed or when it is only a delete", () => {
    const before = snap({ rows: [row({ state: "unknown" })] });
    const after = snap({ rows: [row({ state: "gone", gone_reason: "absent" })] });
    expect(checkInv8(before, after, new FakeCalendar())).toEqual([]);
    const fake = new FakeCalendar();
    fake.pending.push({ op: "delete", calendarId: CAL, eventId: EVT, deadlineMs: NOW + 1000, seq: 1 });
    expect(checkInv8(before, after, fake)).toEqual([]);
  });

  it("a late create whose window has passed no longer holds the row back (A1)", () => {
    const fake = new FakeCalendar();
    fake.pending.push({ op: "create", calendarId: CAL, eventId: EVT, event: { startsAt: START, endsAt: END, summary: "Visit", location: null }, deadlineMs: NOW - 1000, seq: 1 });
    const before = snap({ rows: [row({ state: "unknown" })] });
    const after = snap({ rows: [row({ state: "gone", gone_reason: "absent" })] });
    expect(checkInv8(before, after, fake)).toEqual([]);
  });

  it("and the event it leaves on the calendar is an INV-1 violation", () => {
    const s = snap({ rows: [row({ state: "gone", gone_reason: "absent" })] });
    expect(checkInv1(s, fakeWith([[CAL, EVT]]))[0]).toMatch(/^INV-1/);
    expect(checkInv1(snap({ rows: [] }), fakeWith([[CAL, EVT]]))[0]).toMatch(/no ledger row/);
  });
});

describe("INV-4: a state that reads converged or settled while the calendar disagrees", () => {
  it("a pending visit after the drain", () => {
    const s = snap({ visits: [visit({ status: "pending_external" })], rows: [row({ state: "unknown" })] });
    expect(checkDrain(s, fakeWith(), { editedRows: new Set(), nullOk: new Set() }).join("\n")).toMatch(/INV-4\/L1/);
  });
  it("a live row that is neither converged nor asking anyone", () => {
    const s = snap({ rows: [row({ seen_starts_at: iso(NOW) })] });
    expect(checkDrain(s, fakeWith([[CAL, EVT]]), { editedRows: new Set(), nullOk: new Set() }).join("\n")).toMatch(/INV-4\/L2/);
  });
  it("a row that reads converged while the calendar has other times", () => {
    const fake = new FakeCalendar();
    fake.seed(CAL, { id: EVT, startsAt: iso(NOW), endsAt: iso(NOW + 1000), summary: "Visit", location: null });
    expect(checkDrain(snap(), fake, { editedRows: new Set(), nullOk: new Set() }).join("\n")).toMatch(/INV-4: .*reads converged but the calendar has/);
  });
  it("a write step_op that is still set after the drain", () => {
    const s = snap({ rows: [row({ step_op: "create" })] });
    expect(checkDrain(s, fakeWith([[CAL, EVT]]), { editedRows: new Set(), nullOk: new Set() }).join("\n")).toMatch(/INV-4: .*step_op/);
  });
  it("a cancelled visit that still has an event, and an INV-7 'no current row' that nobody released", () => {
    const cancelled = snap({ visits: [visit({ status: "cancelled" })], rows: [row({ state: "unknown" })] });
    expect(checkDrain(cancelled, fakeWith([[CAL, EVT]]), { editedRows: new Set(), nullOk: new Set() }).join("\n")).toMatch(/INV-7/);
    const none = snap({ visits: [visit({ current_event: null })], rows: [] });
    expect(checkDrain(none, fakeWith(), { editedRows: new Set(), nullOk: new Set() }).join("\n")).toMatch(/INV-7\/R9/);
    expect(checkDrain(none, fakeWith(), { editedRows: new Set(), nullOk: new Set([V]) })).toEqual([]);
  });
});

describe("F2: a connection that stays dead (L3, L4, Q7)", () => {
  const dead = conn({ unavailable_since: iso(NOW - 31 * 60_000), unavailable_count: 3 });
  it("a confirmed visit whose live row does not ask a person is flagged; asking is accepted", () => {
    const silent = snap({ conns: [dead], rows: [row({ state: "unknown", seen_starts_at: null, seen_ends_at: null })], calendar: new Map([[V, "syncing"]]) });
    const found = checkDrain(silent, fakeWith(), { editedRows: new Set(), nullOk: new Set() }).join("\n");
    expect(found).toMatch(/L4\/Q7/);
    const asking = snap({ conns: [dead], rows: [row({ state: "unknown", needs_person: true, seen_starts_at: null, seen_ends_at: null })], calendar: new Map([[V, "needs_person"]]) });
    expect(checkDrain(asking, fakeWith(), { editedRows: new Set(), nullOk: new Set() })).toEqual([]);
  });
  it("a refused current row that reads synced is a Q7 failure; needs_person is fine", () => {
    const refused = [row({ state: "gone", gone_reason: "refused" })];
    const bad = snap({ conns: [dead], rows: refused, calendar: new Map([[V, "synced"]]) });
    expect(checkDrain(bad, fakeWith(), { editedRows: new Set(), nullOk: new Set() }).join("\n")).toMatch(/Q7/);
    const ok = snap({ conns: [dead], rows: refused, calendar: new Map([[V, "needs_person"]]) });
    expect(checkDrain(ok, fakeWith(), { editedRows: new Set(), nullOk: new Set() })).toEqual([]);
  });
});

describe("F3: sent_at kept after no_access (INV-6, INV-9)", () => {
  it("a lost sent_at without a no_access record is flagged, with one it is accepted", () => {
    const before = snap();
    const after = snap({ rows: [row({ sent_at: null })] });
    expect(checkInv6(before, after, ctx())[0]).toMatch(/lost sent_at/);
    expect(checkInv6(before, after, ctx({ noAccessCreate: new Set(["r1"]) }))).toEqual([]);
  });
  it("a visit that became failed with nothing refused is flagged, a refused create is accepted", () => {
    const before = snap({ visits: [visit({ status: "pending_external" })] });
    const afterBad = snap({ visits: [visit({ status: "failed" })], rows: [row({ state: "gone", gone_reason: "absent" })] });
    expect(checkInv9(before, afterBad, evidence())[0]).toMatch(/^INV-9/);
    expect(checkInv9(before, afterBad, evidence({ createsHandedOut: new Map([["r1", 1]]), noAccessCreates: new Map([["r1", 1]]) }))[0]).toMatch(/^INV-9/);
    expect(checkInv9(before, afterBad, evidence({ createsHandedOut: new Map([["r1", 1]]) }))).toEqual([]);
    const refused = snap({ visits: [visit({ status: "failed" })], rows: [row({ state: "gone", gone_reason: "refused" })] });
    expect(checkInv9(before, refused, evidence())).toEqual([]);
  });
});

describe("INV-6: rows never disappear, settled rows never change, check_after never moves earlier", () => {
  it("flags each", () => {
    const before = snap({ rows: [row({ state: "gone", gone_reason: "absent", check_after: iso(NOW + 5000) })] });
    expect(checkInv6(before, snap({ rows: [] }), ctx())[0]).toMatch(/disappeared/);
    expect(checkInv6(before, snap({ rows: [row({ state: "exists" })] }), ctx()).join("\n")).toMatch(/went from gone/);
    const live = snap({ rows: [row({ check_after: iso(NOW + 60_000) })] });
    expect(checkInv6(live, snap({ rows: [row({ check_after: iso(NOW + 1000) })] }), ctx()).join("\n")).toMatch(/moved earlier/);
    expect(checkInv6(live, snap({ rows: [row({ check_after: null })] }), ctx()).join("\n")).toMatch(/cleared/);
    expect(checkInv6(live, snap({ rows: [row({ check_after: null })] }), ctx({ definiteWrite: new Set(["r1"]) }))).toEqual([]);
  });
  it("a tick that moved every clock is not 'earlier'", () => {
    const live = snap({ rows: [row({ check_after: iso(NOW + 60_000) })] });
    expect(checkInv6(live, snap({ rows: [row({ check_after: iso(NOW) })] }), ctx({ shiftMs: 60_000 }))).toEqual([]);
  });
});

describe("INV-10: no write is sent or lands after a release", () => {
  it("flags a call and a landing with a later sequence number", async () => {
    const fake = new FakeCalendar();
    const seq0 = fake.callSeq.length;
    await fake.deleteEvent(CAL, EVT);
    const armed = new Map([[`${CAL}|${EVT}`, seq0]]);
    expect(checkInv10(armed, fake)[0]).toMatch(/was sent after the row was released/);
    const quiet = new FakeCalendar();
    expect(checkInv10(new Map([[`${CAL}|${EVT}`, 0]]), quiet)).toEqual([]);
    const late = new FakeCalendar();
    late.failNext("create", "late_timeout");
    await late.createEvent(CAL, { id: EVT, summary: "x", location: null, timeZone: "UTC", startsAt: START, endsAt: END });
    const mark = late.callSeq[late.callSeq.length - 1]!;
    late.landAll();
    expect(checkInv10(new Map([[`${CAL}|${EVT}`, mark]]), late)[0]).toMatch(/landed after the row was released/);
  });
});

describe("release rules", () => {
  it("R5 and live-needs-person succeed, R6 and an unrelated row do not", () => {
    const refused = snap({ rows: [row({ state: "gone", gone_reason: "refused" })] });
    expect(releaseShouldSucceed(refused, "r1").ok).toBe(true);
    const live = snap({ rows: [row({ state: "unknown", needs_person: true })] });
    expect(releaseShouldSucceed(live, "r1").ok).toBe(true);
    const waiting = snap({ rows: [row({ state: "unknown", needs_person: true, check_after: iso(NOW + 5000) })] });
    expect(releaseShouldSucceed(waiting, "r1")).toMatchObject({ ok: false });
    const writing = snap({ rows: [row({ state: "unknown", needs_person: true, step_op: "delete" })] });
    expect(releaseShouldSucceed(writing, "r1")).toMatchObject({ ok: false }); // no step_until: the write may still be ahead
    expect(releaseShouldSucceed(snap(), "r1")).toMatchObject({ ok: false });
  });

  it("R6: a write step_op whose window has passed, with no live claim, releases (R1 clears it first)", () => {
    const over = row({ state: "unknown", needs_person: true, step_op: "create", step_until: iso(NOW - 3 * 60_000), check_after: iso(NOW - 60_000) });
    expect(releaseShouldSucceed(snap({ rows: [over] }), "r1").ok).toBe(true);
    // a live claim, a window still open, or a check_after still ahead keep the answer busy
    expect(releaseShouldSucceed(snap({ rows: [over], claims: [{ appointmentId: V, untilMs: NOW + 30_000 }] }), "r1").ok).toBe(false);
    expect(releaseShouldSucceed(snap({ rows: [{ ...over, step_until: iso(NOW - 30_000) }] }), "r1").ok).toBe(false);
    expect(releaseShouldSucceed(snap({ rows: [{ ...over, check_after: iso(NOW + 5000) }] }), "r1").ok).toBe(false);
  });
});

describe("begin and present_late (R1, R2, R13)", () => {
  it("begin must not hand out a step inside the window, nor a write within 10 minutes of a refused release", () => {
    const inside = { seq: 1, appointment_id: V, check_after: iso(NOW + 60_000), release_refused_at: null };
    expect(checkBegin(inside, "create", NOW)[0]).toMatch(/inside its settle window/);
    expect(checkBegin(inside, "wait", NOW)).toEqual([]);
    const refused = { seq: 1, appointment_id: V, check_after: null, release_refused_at: iso(NOW - 60_000) };
    expect(checkBegin(refused, "delete", NOW)[0]).toMatch(/R13/);
    expect(checkBegin(refused, "get", NOW)).toEqual([]);
  });
  it("present_late is accepted only for a patch with seen times and leaves exists with a window", () => {
    expect(checkPresentLate({ op: "create", seenStart: START, seenEnd: END }, true, null, NOW)[0]).toMatch(/only a patch/);
    expect(checkPresentLate({ op: "patch", seenStart: null, seenEnd: null }, true, null, NOW)[0]).toMatch(/without seen times/);
    expect(checkPresentLate({ op: "patch", seenStart: START, seenEnd: END }, true, row({ check_after: iso(NOW + 5000) }), NOW)).toEqual([]);
    expect(checkPresentLate({ op: "patch", seenStart: START, seenEnd: END }, true, row({ check_after: null }), NOW).join("\n")).toMatch(/no settle window/);
    expect(checkPresentLate({ op: "patch", seenStart: START, seenEnd: END }, true, row({ state: "gone", gone_reason: "absent" }), NOW).join("\n")).toMatch(/not exists/);
  });
});

describe("INV-2: confirmed only when the calendar holds the visit's times", () => {
  it("flags a missing event and a wrong time", () => {
    const v = visit();
    const good = { id: EVT, startsAt: START, endsAt: END, summary: "x", location: null };
    expect(checkInv2(v, row(), good)).toBeNull();
    expect(checkInv2(v, row(), undefined)).toMatch(/not on calendar/);
    expect(checkInv2(v, row(), { ...good, startsAt: iso(NOW) })).toMatch(/calendar shows/);
    expect(checkInv2(v, null, good)).toMatch(/no current row/);
  });
});

describe("status edges per command, and dead connections", () => {
  const was = snap({ visits: [visit({ status: "confirmed" }), visit({ id: "22222222-2222-2222-2222-222222222222", status: "held", hold_expires_at: iso(NOW + 3_600_000), current_event: null })], rows: [] });
  const now = (a: string, b: string) => snap({ visits: [visit({ status: a as never }), visit({ id: "22222222-2222-2222-2222-222222222222", status: b as never, hold_expires_at: null, current_event: null })], rows: [] });

  it("a job, a tick or a release cannot cancel, finish or confirm a visit it did not touch", () => {
    expect(checkStatusFlow(was, now("cancelled", "held"), EDGES_JOB)[0]).toMatch(/confirmed to cancelled/);
    expect(checkStatusFlow(was, now("completed", "held"), EDGES_JOB)[0]).toMatch(/confirmed to completed/);
    expect(checkStatusFlow(was, now("confirmed", "confirmed"), EDGES_JOB)[0]).toMatch(/held to confirmed/);
    expect(checkStatusFlow(was, now("confirmed", "held"), EDGES_NONE)).toEqual([]);
    expect(checkStatusFlow(was, now("confirmed", "cancelled"), EDGES_NONE)[0]).toMatch(/held to cancelled/);
  });

  it("a confirm may settle its own visit and a cancel may cancel; a hold expires only after its time", () => {
    expect(checkStatusFlow(was, now("confirmed", "pending_external"), EDGES_CONFIRM)).toEqual([]);
    expect(checkStatusFlow(was, now("cancelled", "held"), EDGES_CANCEL)).toEqual([]);
    expect(checkStatusFlow(was, now("confirmed", "expired"), EDGES_JOB)[0]).toMatch(/expired before its hold time/);
    const later = { ...now("confirmed", "expired"), nowMs: NOW + 2 * 3_600_000 };
    expect(checkStatusFlow(was, later, EDGES_JOB)).toEqual([]);
  });

  it("a replaced, revoked or errored connection is dead; a healthy one only after 30 minutes and 3 tries", () => {
    expect(deadByUnavailability(conn({ status: "replaced" }), NOW)).toBe(true);
    expect(deadByUnavailability(conn({ status: "revoked" }), NOW)).toBe(true);
    expect(deadByUnavailability(conn(), NOW)).toBe(false);
    expect(deadByUnavailability(conn({ unavailable_since: iso(NOW - 31 * 60_000), unavailable_count: 3 }), NOW)).toBe(true);
    expect(deadByUnavailability(conn({ unavailable_since: iso(NOW - 10 * 60_000), unavailable_count: 3 }), NOW)).toBe(false);
  });
});
