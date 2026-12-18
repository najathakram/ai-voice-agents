import { describe, expect, it } from "vitest";
import { dayOf, parseQuery, rangeFor, rangeLabel, shiftDate, todayIn } from "@/components/appointments/range";

const NY = "America/New_York";
const NOW = new Date("2027-03-10T15:00:00Z"); // Wednesday 10 Mar 2027 in New York

describe("rangeFor", () => {
  it("day: local midnight to local midnight", () => {
    expect(rangeFor("day", "2027-03-10", NY)).toEqual({ from: "2027-03-10T05:00:00.000Z", to: "2027-03-11T05:00:00.000Z" });
  });

  it("day across the spring DST change is 23 hours long (2027-03-14)", () => {
    const r = rangeFor("day", "2027-03-14", NY);
    expect(r).toEqual({ from: "2027-03-14T05:00:00.000Z", to: "2027-03-15T04:00:00.000Z" });
    expect((Date.parse(r.to) - Date.parse(r.from)) / 3_600_000).toBe(23);
  });

  it("week starts on Sunday and crosses the DST change", () => {
    // 2027-03-14 is a Sunday: the week is Mar 14 to Mar 20, all in daylight time.
    expect(rangeFor("week", "2027-03-17", NY)).toEqual({ from: "2027-03-14T05:00:00.000Z", to: "2027-03-21T04:00:00.000Z" });
    // The week before ends at the change: Mar 7 (standard) to Mar 14 (midnight is still standard).
    expect(rangeFor("week", "2027-03-10", NY)).toEqual({ from: "2027-03-07T05:00:00.000Z", to: "2027-03-14T05:00:00.000Z" });
  });

  it("month is a 6 row grid of 42 days from the Sunday on or before the 1st", () => {
    const r = rangeFor("month", "2027-03-14", NY);
    // 1 Mar 2027 is a Monday, so the grid starts Sunday 28 Feb (standard time) and ends 42 days later.
    expect(r.from).toBe("2027-02-28T05:00:00.000Z");
    expect(r.to).toBe("2027-04-11T04:00:00.000Z");
    const days = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000);
    expect(days).toBe(42);
  });

  it("month grid is 6 rows even for a month that fits in 4 (Feb 2026 starts on a Sunday)", () => {
    const r = rangeFor("month", "2026-02-15", "UTC");
    expect(r).toEqual({ from: "2026-02-01T00:00:00.000Z", to: "2026-03-15T00:00:00.000Z" });
  });

  it("list uses the week range", () => {
    expect(rangeFor("list", "2027-03-10", NY)).toEqual(rangeFor("week", "2027-03-10", NY));
  });

  it("uses the tenant zone, not UTC", () => {
    expect(rangeFor("day", "2027-06-01", "Asia/Tokyo").from).toBe("2027-05-31T15:00:00.000Z");
  });
});

describe("shiftDate", () => {
  it("moves by the view", () => {
    expect(shiftDate("day", "2027-03-14", 1)).toBe("2027-03-15");
    expect(shiftDate("day", "2027-03-01", -1)).toBe("2027-02-28");
    expect(shiftDate("week", "2027-03-14", -1)).toBe("2027-03-07");
    expect(shiftDate("list", "2027-12-28", 1)).toBe("2028-01-04");
    expect(shiftDate("month", "2027-01-31", 1)).toBe("2027-02-28");
    expect(shiftDate("month", "2027-01-15", -1)).toBe("2026-12-15");
  });
});

describe("parseQuery", () => {
  it("reads a good query", () => {
    const v = "6f1c1f5e-1b0a-4d3e-9a44-0a1b2c3d4e5f";
    expect(parseQuery({ view: "day", date: "2027-03-14", v }, NY, NOW)).toEqual({ view: "day", date: "2027-03-14", visitId: v });
  });

  it("falls back to the week of today for bad values", () => {
    const want = { view: "week", date: "2027-03-10", visitId: null };
    expect(parseQuery({}, NY, NOW)).toEqual(want);
    expect(parseQuery({ view: "year", date: "tomorrow", v: "not an id" }, NY, NOW)).toEqual(want);
    expect(parseQuery({ view: ["day", "week"], date: "2027-02-30" }, NY, NOW)).toEqual(want);
  });

  it("keeps a good date when only the view is bad, and a good view when only the date is bad", () => {
    expect(parseQuery({ view: "nope", date: "2027-03-14" }, NY, NOW)).toEqual({ view: "week", date: "2027-03-14", visitId: null });
    expect(parseQuery({ view: "month", date: "x" }, NY, NOW)).toEqual({ view: "month", date: "2027-03-10", visitId: null });
  });
});

describe("todayIn and dayOf", () => {
  it("use the tenant zone", () => {
    const now = new Date("2027-03-10T02:30:00Z");
    expect(todayIn("America/Chicago", now)).toBe("2027-03-09");
    expect(todayIn("UTC", now)).toBe("2027-03-10");
    expect(dayOf("2027-03-14T06:30:00Z", NY)).toBe("2027-03-14");
    expect(dayOf("2027-03-14T03:30:00Z", NY)).toBe("2027-03-13");
  });
});

describe("rangeLabel", () => {
  // The year is named only when it is not the current one (Q96 UX: short enough for one line at 390).
  it.each([
    ["week", "2027-12-08", "2027", "Dec 5-11"],
    ["list", "2027-12-08", "2027", "Dec 5-11"],
    ["week", "2027-12-01", "2027", "Nov 28 - Dec 4"],
    ["week", "2027-12-29", "2027", "Dec 26, 2027 - Jan 1, 2028"],
    ["day", "2027-12-08", "2027", "Wed, Dec 8"],
    ["month", "2027-12-08", "2027", "December"],
    ["week", "2027-12-08", "2026", "Dec 5-11, 2027"],
    ["week", "2027-12-01", "2026", "Nov 28 - Dec 4, 2027"],
    ["day", "2027-12-08", "2026", "Wed, Dec 8, 2027"],
    ["month", "2027-12-08", "2026", "December 2027"],
  ] as const)("%s %s in %s", (view, date, thisYear, want) => {
    expect(rangeLabel(view, date, thisYear)).toBe(want);
  });
});
