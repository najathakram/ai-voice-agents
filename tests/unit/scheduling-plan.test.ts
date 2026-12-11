import { describe, expect, it } from "vitest";
import { eventIdFor, type PlanEvent, type PlanVisit, planCalendar } from "@/modules/scheduling/sync";

/**
 * The planner decides what Google should show against what it shows, as one pure function (P26, decision O2). One row per
 * ownership rule: the same inputs always give the same single action. The planner may touch an event only when its id
 * parses as `eventIdFor(visit, gen)` for a visit of this tenant, and a listing that is not complete decides nothing.
 */

const T = "11111111-1111-1111-1111-111111111111";
const CAL = "cal-a";
const NOW = new Date("2026-12-11T12:00:00.000Z");
const V1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const V2 = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const START = "2026-12-20T15:00:00.000Z";
const END = "2026-12-20T16:00:00.000Z";

const visit = (over: Partial<PlanVisit> = {}): PlanVisit => ({
  id: V1,
  status: "confirmed",
  calendarId: CAL,
  gen: 0,
  version: 4,
  synced: 4,
  problem: null,
  startsAt: START,
  endsAt: END,
  ...over,
});
const event = (over: Partial<PlanEvent> = {}): PlanEvent => ({
  id: eventIdFor(V1, 0),
  startsAt: START,
  endsAt: END,
  tenant: T,
  version: 4,
  cancelled: false,
  ...over,
});
const plan = (visits: PlanVisit[], events: PlanEvent[], complete = true) =>
  planCalendar(visits, events, NOW, { tenantId: T, calendarId: CAL, complete }).map((p) => p.action);

describe("planCalendar: one row per ownership rule", () => {
  it("the event id is the visit uuid without hyphens plus two hex digits of the generation", () => {
    expect(eventIdFor(V1, 0)).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa00");
    expect(eventIdFor(V1, 255)).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaff");
  });

  it("the event shows the row's times and the copy is current: nothing to do", () => {
    expect(plan([visit()], [event()])).toEqual(["none"]);
  });
  it("the event shows the row's times but the copy was behind: record it (the only way a visit becomes synced)", () => {
    expect(plan([visit({ synced: 3 })], [event()])).toEqual(["record"]);
    expect(plan([visit({ synced: null })], [event()])).toEqual(["record"]);
  });
  it("other times with an older stamp are our own late or stale write: patched, not asked", () => {
    expect(plan([visit()], [event({ startsAt: "2026-12-20T14:00:00.000Z", endsAt: "2026-12-20T15:00:00.000Z", version: 3 })])).toEqual(["patch"]);
    expect(plan([visit()], [event({ startsAt: "2026-12-20T14:00:00.000Z", endsAt: "2026-12-20T15:00:00.000Z", version: null })])).toEqual(["patch"]);
  });
  it("other times under our newest stamp are a person's edit: ask, never revert silently", () => {
    const plans = planCalendar([visit()], [event({ startsAt: "2026-12-20T16:00:00.000Z", endsAt: "2026-12-20T17:00:00.000Z" })], NOW, { tenantId: T, calendarId: CAL, complete: true });
    expect(plans.map((p) => p.action)).toEqual(["ask"]);
    expect(plans[0]).toMatchObject({ problem: "edited_in_google", seen: { startsAt: "2026-12-20T16:00:00.000Z", endsAt: "2026-12-20T17:00:00.000Z" } });
  });
  it("a visit that is cancelled, failed or expired has no event: any generation of it is deleted", () => {
    for (const status of ["cancelled", "failed", "expired"] as const) {
      expect(plan([visit({ status, synced: null })], [event(), event({ id: eventIdFor(V1, 2) })])).toEqual(["delete", "delete"]);
    }
  });
  it("completed and no_show keep their event (they can return to confirmed)", () => {
    expect(plan([visit({ status: "completed" })], [event()])).toEqual(["none"]);
    expect(plan([visit({ status: "no_show" })], [event()])).toEqual(["none"]);
  });
  it("a live visit that now has no calendar wants no event here: delete", () => {
    expect(plan([visit({ calendarId: null })], [event()])).toEqual(["delete"]);
  });
  it("a lower generation is deleted only after the current one is synced", () => {
    const v = visit({ gen: 1 });
    expect(plan([v], [event({ id: eventIdFor(V1, 0) }), event({ id: eventIdFor(V1, 1) })])).toEqual(["delete", "none"]);
    expect(plan([{ ...v, synced: null }], [event({ id: eventIdFor(V1, 0) })])).toEqual(["none"]);
  });
  it("a visit with no calendar wants no copy of any generation: an older one is deleted without waiting for a sync (P26 review 2)", () => {
    const v = visit({ gen: 2, calendarId: null, synced: null });
    expect(plan([v], [event({ id: eventIdFor(V1, 1) }), event({ id: eventIdFor(V1, 2) })])).toEqual(["delete", "delete"]);
  });
  it("a higher generation than the visit's, or one on another calendar than the visit's, is only reported", () => {
    expect(plan([visit({ gen: 0 })], [event({ id: eventIdFor(V1, 1) })])).toEqual(["none"]);
    expect(plan([visit({ calendarId: "cal-b" })], [event()])).toEqual(["none"]);
  });
  it("an id that is not ours to touch is left alone: unknown visit, unreadable id, another tenant's stamp", () => {
    expect(plan([visit()], [event(), event({ id: eventIdFor(V2, 0) })])).toEqual(["none", "none"]);
    expect(plan([visit()], [event(), event({ id: "not-an-id" })])).toEqual(["none", "none"]);
    expect(plan([visit({ status: "cancelled" })], [event({ tenant: "22222222-2222-2222-2222-222222222222" })])).toEqual(["none"]);
  });
  it("the same id twice is reported and neither copy is deleted", () => {
    const out = planCalendar([visit()], [event(), event()], NOW, { tenantId: T, calendarId: CAL, complete: true });
    expect(out.map((p) => p.action)).toEqual(["ask"]);
    expect(out[0]).toMatchObject({ problem: "duplicate" });
  });
  it("a visit that a person was asked about, or that is kept off Google, is not written to", () => {
    for (const problem of ["edited_in_google", "removed_in_google", "duplicate", "refused", "off"] as const) {
      expect(plan([visit({ problem })], [event({ startsAt: "2026-12-20T16:00:00.000Z", endsAt: "2026-12-20T17:00:00.000Z" })])).toEqual(["none"]);
    }
  });
  it("a cancelled stub in a listing is neither present, nor deleted, nor asked about", () => {
    expect(plan([visit({ status: "cancelled" })], [event({ cancelled: true, startsAt: null, endsAt: null, tenant: null, version: null })])).toEqual(["none"]);
  });
  it("a clean visit missing from a complete listing is probed by id (absence in a list never counts); a dirty one is the sync's job", () => {
    expect(plan([visit()], [])).toEqual(["probe"]);
    expect(plan([visit({ synced: 3 })], [])).toEqual(["none"]);
    expect(plan([visit({ synced: null })], [])).toEqual(["none"]);
  });
  it("a visit that ended more than a day ago is outside the listing window: no probe", () => {
    expect(plan([visit({ startsAt: "2026-12-09T09:00:00.000Z", endsAt: "2026-12-09T10:00:00.000Z" })], [])).toEqual(["none"]);
  });
  it("a listing that is not complete decides nothing: no delete, no ask, no probe", () => {
    expect(plan([visit({ status: "cancelled" }), visit({ id: V2 })], [event(), event({ id: eventIdFor(V1, 3) })], false).every((a) => a === "none")).toBe(true);
    expect(plan([visit()], [], false)).toEqual(["none"]);
  });
});
