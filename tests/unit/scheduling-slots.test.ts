import { describe, expect, it } from "vitest";
import { Temporal } from "temporal-polyfill";
import {
  computeSlots,
  computeSlotsReport,
  explainConflict,
  hoursProblems,
  insideOpeningHours,
  nextFreeSlots,
  type BusyBlock,
  type SlotInput,
} from "@/modules/scheduling/slots";
import { firstStarts } from "@/modules/scheduling/voice";

const TZ = "America/New_York";
const weekdays = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, opens: "08:00", closes: "17:00" }));
const type = { durationMinutes: 60, bufferBeforeMinutes: 15, bufferAfterMinutes: 15, minLeadMinutes: 120, horizonDays: 60 };
const A = "staff-a";
const B = "staff-b";
// Wednesday 2026-12-09 09:00 in New York.
const NOW = "2026-12-09T14:00:00Z";

function input(over: Partial<SlotInput> = {}): SlotInput {
  return {
    timeZone: TZ,
    hours: weekdays,
    closedDates: [],
    type,
    staff: [A],
    busy: [],
    now: NOW,
    from: "2026-12-10T00:00:00Z",
    to: "2026-12-11T00:00:00Z",
    applyLeadTime: false,
    ...over,
  };
}

const local = (iso: string) => Temporal.Instant.from(iso).toZonedDateTimeISO(TZ).toPlainDateTime().toString().slice(0, 16);

describe("opening hours and the grid", () => {
  it("offers every half hour that fits before closing, in local time", () => {
    const s = computeSlots(input())[A]!;
    expect(local(s[0]!)).toBe("2026-12-10T08:00");
    // 08:00 .. 16:00 (a 60 minute visit starting 16:00 ends exactly at closing); 17 slots.
    expect(s).toHaveLength(17);
    expect(local(s.at(-1)!)).toBe("2026-12-10T16:00");
  });

  it("offers nothing on a weekday with no hours (Saturday, Sunday)", () => {
    const s = computeSlots(input({ from: "2026-12-12T00:00:00Z", to: "2026-12-14T00:00:00Z" }))[A]!;
    expect(s).toEqual([]);
  });

  it("offers nothing on a closed date", () => {
    expect(computeSlots(input({ closedDates: ["2026-12-10"] }))[A]).toEqual([]);
  });

  it("never offers a slot that starts in the past, and respects the lead time only when asked", () => {
    const sameDay = { from: "2026-12-09T00:00:00Z", to: "2026-12-10T05:00:00Z" };
    const member = computeSlots(input({ ...sameDay }))[A]!;
    expect(local(member[0]!)).toBe("2026-12-09T09:30"); // after 09:00 now
    const receptionist = computeSlots(input({ ...sameDay, applyLeadTime: true }))[A]!;
    expect(local(receptionist[0]!)).toBe("2026-12-09T11:00"); // now + 120 minutes, on the grid
  });

  it("stops at the horizon", () => {
    const far = computeSlots(input({ type: { ...type, horizonDays: 2 }, from: "2026-12-09T00:00:00Z", to: "2027-02-01T00:00:00Z" }))[A]!;
    const last = Date.parse(far.at(-1)!);
    expect(last).toBeLessThanOrEqual(Date.parse(NOW) + 2 * 24 * 3600_000);
    expect(far.length).toBeGreaterThan(0);
  });
});

describe("busy time and buffers", () => {
  const busy = (staffId: string, start: string, end: string, source: BusyBlock["source"] = "visit"): BusyBlock => ({ staffId, start, end, source });

  it("blocks overlapping slots, counts buffers, and lets a block that only touches through", () => {
    // Existing visit blocked 10:00-12:00 local (15 min buffers already in): 15:00Z-17:00Z.
    const s = computeSlots(input({ busy: [busy(A, "2026-12-10T15:00:00Z", "2026-12-10T17:00:00Z")] }))[A]!.map(local);
    // A new visit at 08:30 blocks 08:15-09:45 (ok); at 09:00 blocks 08:45-10:15 -> overlaps 10:00 -> refused.
    expect(s).toContain("2026-12-10T08:30");
    expect(s).not.toContain("2026-12-10T09:00");
    expect(s).not.toContain("2026-12-10T11:30");
    // 12:15 start would block 12:00-13:30: touches the end 12:00 exactly -> allowed, but 12:15 is off grid; 12:30 is fine.
    expect(s).toContain("2026-12-10T12:30");
    // An 11:00 visit blocks 10:45-12:15 and overlaps.
    expect(s).not.toContain("2026-12-10T11:00");
  });

  it("treats outside busy times as blocks, per person only", () => {
    const out = computeSlots(input({ staff: [A, B], busy: [busy(A, "2026-12-10T13:00:00Z", "2026-12-10T14:00:00Z", "external")] }));
    expect(out[A]!.map(local)).not.toContain("2026-12-10T08:30");
    expect(out[B]!.map(local)).toContain("2026-12-10T08:30");
  });

  it("offers a time that exactly touches a neighbour block (half-open intervals)", () => {
    // Other block ends 14:00Z (09:00 local). A visit at 09:15 would block 09:00-10:30: touches, allowed; grid has 09:30 not 09:15.
    const s = computeSlots(input({ type: { ...type, bufferBeforeMinutes: 0, bufferAfterMinutes: 0 }, busy: [busy(A, "2026-12-10T13:00:00Z", "2026-12-10T14:00:00Z")] }))[A]!.map(local);
    expect(s).toContain("2026-12-10T09:00");
    expect(s).not.toContain("2026-12-10T08:30");
  });
});

describe("daylight saving, America/New_York", () => {
  it("spring forward (2026-03-08): the 2 am hour does not exist and offers no slot in it", () => {
    const s = computeSlots(
      input({
        hours: [{ weekday: 0, opens: "01:00", closes: "05:00" }],
        type: { ...type, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, minLeadMinutes: 0, horizonDays: 400 },
        now: "2026-03-01T00:00:00Z",
        from: "2026-03-08T00:00:00Z",
        to: "2026-03-09T00:00:00Z",
      }),
    )[A]!;
    expect(s.map(local)).toEqual(["2026-03-08T01:00", "2026-03-08T01:30", "2026-03-08T03:00", "2026-03-08T03:30", "2026-03-08T04:00"]);
    // The visit at 01:30 spans the jump: real 60 minutes, ends 03:30 local.
    expect(s.map((x) => insideOpeningHours({ timeZone: TZ, hours: [{ weekday: 0, opens: "01:00", closes: "05:00" }], closedDates: [], type: { ...type, bufferBeforeMinutes: 0, bufferAfterMinutes: 0 } }, Date.parse(x))).every(Boolean)).toBe(true);
  });

  it("fall back (2026-11-01): the repeated 1 am hour is offered twice in real time", () => {
    const s = computeSlots(
      input({
        hours: [{ weekday: 0, opens: "00:30", closes: "03:30" }],
        type: { ...type, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, minLeadMinutes: 0, horizonDays: 400 },
        now: "2026-10-25T00:00:00Z",
        from: "2026-11-01T00:00:00Z",
        to: "2026-11-02T00:00:00Z",
      }),
    )[A]!;
    expect(s).toEqual([
      "2026-11-01T04:30:00.000Z",
      "2026-11-01T05:00:00.000Z",
      "2026-11-01T05:30:00.000Z",
      "2026-11-01T06:00:00.000Z",
      "2026-11-01T06:30:00.000Z",
      "2026-11-01T07:00:00.000Z",
      "2026-11-01T07:30:00.000Z",
    ]);
    // 01:30 local happens twice (05:30Z and 06:30Z): both are distinct, valid slots.
    expect(s.map(local).filter((x) => x.endsWith("01:30"))).toHaveLength(2);
  });

  it("a normal weekday keeps the same local opening time either side of the change", () => {
    const first = (day: string) => computeSlots(input({ now: "2026-03-01T00:00:00Z", from: `${day}T00:00:00Z`, to: `${day}T23:59:00Z`, type: { ...type, horizonDays: 400 } }))[A]![0]!;
    expect(local(first("2026-03-09"))).toBe("2026-03-09T08:00"); // Monday after spring forward
    expect(local(first("2026-11-02"))).toBe("2026-11-02T08:00"); // Monday after fall back
  });
});

describe("what is offered is what the database accepts", () => {
  it("every offered slot is inside hours, in the future, and does not overlap a busy block", () => {
    const busy: BusyBlock[] = [
      { staffId: A, start: "2026-12-14T15:00:00Z", end: "2026-12-14T17:30:00Z", source: "visit" },
      { staffId: A, start: "2026-12-15T13:00:00Z", end: "2026-12-15T20:00:00Z", source: "external" },
    ];
    const i = input({ busy, closedDates: ["2026-12-17"], from: "2026-12-09T00:00:00Z", to: "2026-12-31T00:00:00Z", applyLeadTime: true });
    const slots = computeSlots(i)[A]!;
    expect(slots.length).toBeGreaterThan(50);
    for (const iso of slots) {
      const t = Date.parse(iso);
      expect(insideOpeningHours(i, t)).toBe(true);
      expect(t).toBeGreaterThanOrEqual(Date.parse(NOW) + type.minLeadMinutes * 60_000);
      const block = { s: t - 15 * 60_000, e: t + 75 * 60_000 };
      for (const b of busy) expect(Date.parse(b.start) < block.e && block.s < Date.parse(b.end)).toBe(false);
    }
  });
});

describe("next free times and why a time is taken", () => {
  it("returns the earliest times across people, soonest first", () => {
    const i = input({
      staff: [A, B],
      busy: [{ staffId: A, start: "2026-12-10T13:00:00Z", end: "2026-12-10T15:00:00Z", source: "visit" }],
    });
    const next = nextFreeSlots(i, 3);
    expect(next).toHaveLength(3);
    expect(next[0]).toEqual({ staffId: B, start: "2026-12-10T13:00:00.000Z" });
    expect(next.map((n) => n.start)).toEqual([...next.map((n) => n.start)].sort());
  });

  it("names the blocking visit, the person's next times, and who else is free at that time", () => {
    const busy: BusyBlock[] = [{ staffId: A, start: "2026-12-10T15:00:00Z", end: "2026-12-10T17:00:00Z", source: "visit", appointmentId: "v1" }];
    const { from: _f, to: _t, ...rest } = input({ staff: [A, B], busy });
    void _f;
    void _t;
    const why = explainConflict(rest, { staffId: A, start: "2026-12-10T15:30:00.000Z", suggestions: 2 });
    expect(why.conflicts.map((c) => c.appointmentId)).toEqual(["v1"]);
    expect(why.nextForStaff).toHaveLength(2);
    expect(why.nextForStaff.every((x) => Date.parse(x) > Date.parse("2026-12-10T15:30:00Z"))).toBe(true);
    expect(why.freeAtThatTime).toEqual([B]);
  });
});

describe("H11: bad stored hours never throw and are reported", () => {
  const bad = [
    { weekday: 4, opens: "10:00", closes: "09:00" },
    { weekday: 4, opens: "nonsense", closes: "17:00" },
    { weekday: 9, opens: "08:00", closes: "17:00" },
    { weekday: 3, opens: "00:00", closes: "23:59:30" },
  ];

  it("skips the bad rows, keeps the good ones, and says why", () => {
    const hours = [...weekdays.filter((h) => h.weekday !== 3 && h.weekday !== 4), ...bad];
    expect(() => computeSlots(input({ hours }))).not.toThrow();
    expect(computeSlots(input({ hours }))[A]).toEqual([]); // Thursday 2026-12-10 has only bad rows
    expect(hoursProblems(hours).map((p) => p.reason).sort()).toEqual(["bad_weekday", "closes_after_2359", "not_before_close", "unreadable"]);
  });

  it("a day that closes at 23:59 is usable; one that closes later is not", () => {
    const late = [{ weekday: 4, opens: "10:00", closes: "23:59" }];
    expect(computeSlots(input({ hours: late }))[A]!.length).toBeGreaterThan(0);
    expect(hoursProblems(late)).toEqual([]);
  });

  it("the reports carry the problems and whether an outside calendar could not be read", () => {
    const r = computeSlotsReport(input({ hours: bad, externalUnavailable: true }));
    expect(r.externalUnavailable).toBe(true);
    expect(r.hoursProblems).toHaveLength(4);
    expect(computeSlotsReport(input()).externalUnavailable).toBe(false);
  });

  it("explainConflict repeats externalUnavailable", () => {
    const { from: _f, to: _t, ...rest } = input({ externalUnavailable: true });
    void _f;
    void _t;
    expect(explainConflict(rest, { staffId: A, start: "2026-12-10T15:30:00.000Z", suggestions: 1 }).externalUnavailable).toBe(true);
  });
});

describe("firstStarts (Q147o)", () => {
  // 2026-12-10, New York is UTC-5: 08:00, 08:30, 09:00, 14:00 and 14:30 local, over two people.
  const at = (hhmm: string) => `2026-12-10T${hhmm}:00.000Z`;
  const slots = { a: [at("13:00"), at("13:30"), at("19:30")], b: [at("13:00"), at("14:00"), at("19:00")] };
  const starts = (from: string | null) => firstStarts(slots, "America/New_York", from);

  it("gives the first three distinct starts at or after the time the caller can do", () => {
    expect(starts("12:00")).toEqual([at("19:00"), at("19:30")]);
    expect(starts("08:30")).toEqual([at("13:30"), at("14:00"), at("19:00")]);
  });

  it("reads a one digit hour as that hour in the morning", () => {
    expect(starts("9:00")).toEqual([at("14:00"), at("19:00"), at("19:30")]);
  });

  it.each([null, "", "afternoon", "2pm", "25:00", "9", "9:0"])("ignores anything that is not HH:MM: %j", (from) => {
    expect(starts(from)).toEqual([at("13:00"), at("13:30"), at("14:00")]);
  });
});
