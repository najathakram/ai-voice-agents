import { describe, expect, it } from "vitest";
import {
  LEAD_PRESETS,
  NEW_TYPE_DRAFT,
  STANDARD_LABEL,
  bookedVisitsNote,
  closedDayProblem,
  dayViewHref,
  closedDaysNow,
  clockLabel,
  dayInZone,
  dayLabel,
  describeType,
  hoursKey,
  hoursPayload,
  hoursProblems,
  isRealDay,
  leadOptions,
  minutesText,
  openDayCount,
  parsePreviousHours,
  personProblems,
  sameIds,
  settingsMessage,
  standardWeek,
  typeProblems,
  typeToDraft,
  typeValues,
  visitTypesLine,
  weekFromRows,
  WEEK_ORDER,
} from "@/components/settings/scheduling/model";
import { SETTINGS_SECTIONS, canOpenSection, sectionsFor } from "@/app/(app)/settings/sections";

describe("people", () => {
  it("a name is required and both texts have a length limit", () => {
    expect(personProblems({ name: "  ", roleLabel: "" }).name).toBe("Enter a name.");
    expect(personProblems({ name: "x".repeat(81), roleLabel: "" }).name).toContain("80");
    expect(personProblems({ name: "Alice", roleLabel: "y".repeat(61) }).roleLabel).toContain("60");
    expect(personProblems({ name: "Alice", roleLabel: "Estimator" })).toEqual({});
  });

  it("compares lists of ids without caring about order", () => {
    expect(sameIds(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameIds(["a"], ["a", "b"])).toBe(false);
    expect(sameIds([], [])).toBe(true);
  });

  it("says what a person does, and that no restriction means every visit type", () => {
    const types = [{ id: "t1", name: "Estimate" }, { id: "t2", name: "Site visit" }];
    expect(visitTypesLine(undefined, types)).toBe("Can do every visit type.");
    expect(visitTypesLine([], types)).toBe("Can do every visit type.");
    expect(visitTypesLine(["t2", "t1"], types)).toBe("Only does: Site visit, Estimate.");
  });
});

describe("visit types", () => {
  it("the starting draft is valid", () => {
    expect(typeProblems({ ...NEW_TYPE_DRAFT, name: "Free estimate" })).toEqual({});
  });

  it("each number has its own message and range, matching the database", () => {
    const bad = typeProblems({ name: "", duration: "14", before: "241", after: "-1", lead: "43201", horizon: "181" });
    expect(Object.keys(bad).sort()).toEqual(["after", "before", "duration", "horizon", "lead", "name"]);
    expect(bad.duration).toBe("Length must be a whole number from 15 to 480 minutes.");
    expect(bad.before).toBe("Kept free before must be a whole number from 0 to 240 minutes.");
    expect(bad.after).toContain("Kept free after");
    expect(bad.lead).toContain("Notice needed");
    expect(bad.horizon).toBe("Days ahead it can be booked must be a whole number from 1 to 180 days.");
    expect(typeProblems({ ...NEW_TYPE_DRAFT, name: "A", duration: "15", before: "0", after: "240", lead: "0", horizon: "1" })).toEqual({});
    expect(typeProblems({ ...NEW_TYPE_DRAFT, name: "A", duration: "480", lead: "43200", horizon: "180" })).toEqual({});
  });

  it("refuses text that is not a whole number", () => {
    for (const v of ["", "4.5", "1e3", "abc", " "]) expect(typeProblems({ ...NEW_TYPE_DRAFT, name: "A", duration: v }).duration).toBeDefined();
    expect(typeProblems({ ...NEW_TYPE_DRAFT, name: "A", duration: " 45 " }).duration).toBeUndefined();
  });

  it("turns a valid draft into the numbers the action takes, and back", () => {
    const row = { id: "t1", name: "Estimate", durationMinutes: 90, bufferBeforeMinutes: 15, bufferAfterMinutes: 30, minLeadMinutes: 1440, horizonDays: 60, active: true };
    const draft = typeToDraft(row);
    expect(draft).toEqual({ name: "Estimate", duration: "90", before: "15", after: "30", lead: "1440", horizon: "60" });
    expect(typeValues({ ...draft, name: " Estimate " })).toEqual({ name: "Estimate", durationMinutes: 90, bufferBeforeMinutes: 15, bufferAfterMinutes: 30, minLeadMinutes: 1440, horizonDays: 60 });
  });

  it("offers the usual notice choices and keeps an unusual saved one", () => {
    expect(leadOptions("120").map((o) => o.value)).toEqual(LEAD_PRESETS.map((p) => String(p.value)));
    const odd = leadOptions("90");
    expect(odd.find((o) => o.value === "90")?.label).toBe("90 minutes");
    expect(odd.map((o) => Number(o.value))).toEqual([...odd.map((o) => Number(o.value))].sort((a, b) => a - b));
  });

  it("describes a type in plain words", () => {
    expect(describeType({ durationMinutes: 60, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, minLeadMinutes: 120, horizonDays: 30 })).toBe(
      "1 hour. No time kept before or after. Booked at least 2 hours ahead, up to 30 days out.",
    );
    expect(describeType({ durationMinutes: 45, bufferBeforeMinutes: 15, bufferAfterMinutes: 30, minLeadMinutes: 0, horizonDays: 1 })).toBe(
      "45 minutes. 15 minutes kept before and 30 minutes after. No notice needed, up to 1 day out.",
    );
    expect(minutesText(1440)).toBe("1 day");
    expect(minutesText(10_080)).toBe("7 days");
  });
});

describe("opening hours", () => {
  it("the standard week is Monday to Friday, 8 am to 5 pm, and nothing else", () => {
    expect(STANDARD_LABEL).toBe("Standard hours: Monday to Friday, 8 am to 5 pm");
    const week = standardWeek();
    expect(hoursPayload(week)).toEqual([1, 2, 3, 4, 5].map((weekday) => ({ weekday, opens: "08:00", closes: "17:00" })));
    expect(openDayCount(week)).toBe(5);
    expect(week.map((d) => d.weekday)).toEqual([...WEEK_ORDER]);
  });

  it("reads stored rows (seconds and all) into a Monday-first week", () => {
    const week = weekFromRows([
      { weekday: 0, opens: "09:00:00", closes: "12:30:00" },
      { weekday: 3, opens: "07:30:00", closes: "16:00:00" },
    ]);
    expect(week.map((d) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(week.filter((d) => d.open).map((d) => `${d.weekday} ${d.opens}-${d.closes}`)).toEqual(["3 07:30-16:00", "0 09:00-12:30"]);
    expect(hoursKey(week)).toBe("0@09:00-12:30|3@07:30-16:00");
  });

  it("two weeks are the same when the same days are open at the same times", () => {
    const a = standardWeek();
    const b = standardWeek().map((d) => (d.open ? d : { ...d, opens: "06:00" }));
    expect(hoursKey(a)).toBe(hoursKey(b));
    expect(hoursKey(a)).not.toBe(hoursKey(a.map((d) => (d.weekday === 1 ? { ...d, closes: "16:00" } : d))));
    expect(hoursKey(weekFromRows([]))).toBe("");
  });

  it("explains every time the database would refuse", () => {
    const week = standardWeek().map((d) => {
      if (d.weekday === 1) return { ...d, opens: "17:00", closes: "08:00" };
      if (d.weekday === 2) return { ...d, opens: "08:00", closes: "08:00" };
      if (d.weekday === 3) return { ...d, opens: "", closes: "17:00" };
      return d;
    });
    const found = hoursProblems(week);
    expect(found[1]).toBe("Monday must close after it opens.");
    expect(found[2]).toBe("Tuesday must close after it opens.");
    expect(found[3]).toBe("Enter an opening and a closing time for Wednesday.");
    expect(found[4]).toBeUndefined();
    expect(hoursProblems(standardWeek())).toEqual({});
  });

  it("a closed day with odd times is not a problem", () => {
    expect(hoursProblems(standardWeek().map((d) => (d.open ? d : { ...d, opens: "", closes: "" })))).toEqual({});
  });

  it("reads the previous week a save returns, and refuses anything else", () => {
    expect(parsePreviousHours([{ weekday: 1, opens: "08:00", closes: "17:00" }])).toEqual([{ weekday: 1, opens: "08:00", closes: "17:00" }]);
    expect(parsePreviousHours([])).toEqual([]);
    expect(parsePreviousHours(undefined)).toBeNull();
    expect(parsePreviousHours([{ weekday: 9, opens: "08:00", closes: "17:00" }])).toBeNull();
    expect(parsePreviousHours("nope")).toBeNull();
  });

  it("writes times the way people say them", () => {
    expect(clockLabel("08:00")).toBe("8:00 am");
    expect(clockLabel("12:00")).toBe("12:00 pm");
    expect(clockLabel("00:30")).toBe("12:30 am");
    expect(clockLabel("17:05")).toBe("5:05 pm");
  });
});

describe("closed days", () => {
  it("knows today in the business time zone, not the server's", () => {
    const at = new Date("2026-12-12T03:30:00Z");
    expect(dayInZone(at, "America/New_York")).toBe("2026-12-11");
    expect(dayInZone(at, "Pacific/Auckland")).toBe("2026-12-12");
  });

  it("checks that a day is real", () => {
    expect(isRealDay("2026-12-25")).toBe(true);
    expect(isRealDay("2026-02-29")).toBe(false);
    expect(isRealDay("2028-02-29")).toBe(true);
    expect(isRealDay("12/25/2026")).toBe(false);
    expect(isRealDay("")).toBe(false);
  });

  it("labels a plain date the same everywhere", () => {
    expect(dayLabel("2026-12-25")).toBe("Fri, Dec 25, 2026");
    expect(dayLabel("nonsense")).toBe("nonsense");
  });

  it("each way a closed day can be wrong has its own message", () => {
    const today = "2026-12-11";
    expect(closedDayProblem("", "", [], today)).toBe("Pick the day you will be closed.");
    expect(closedDayProblem("2026-13-40", "", [], today)).toBe("Pick the day you will be closed.");
    expect(closedDayProblem("2026-12-10", "", [], today)).toBe("Pick today or a later day.");
    expect(closedDayProblem("2026-12-25", "", ["2026-12-25"], today)).toBe("That day is already closed.");
    expect(closedDayProblem("2026-12-25", "x".repeat(121), [], today)).toContain("120");
    expect(closedDayProblem("2026-12-11", "Day off", [], today)).toBeNull();
  });

  it("a day removed on this screen no longer counts as closed, a true duplicate still does", () => {
    const shown = closedDaysNow(["2026-12-25", "2026-12-26"], new Set(["2026-12-25"]));
    expect(shown).toEqual(["2026-12-26"]);
    expect(closedDayProblem("2026-12-25", "", shown, "2026-12-11")).toBeNull();
    expect(closedDayProblem("2026-12-26", "", shown, "2026-12-11")).toBe("That day is already closed.");
  });
});

describe("words", () => {
  it("has_future_visits is a plain sentence that names the person and says what to do", () => {
    const text = settingsMessage("has_future_visits", "Alice");
    expect(text).toBe("Alice has visits coming up, so they cannot be deactivated yet. Move or cancel those visits first.");
    expect(settingsMessage("has_future_visits")).toContain("This person has visits coming up");
  });

  it("no refusal shows a code, and none uses an en or em dash", () => {
    for (const code of ["has_future_visits", "user_in_use", "invalid", "not_found", "forbidden", "failed", "busy", "slot_taken"] as const) {
      const text = settingsMessage(code, "Alice");
      expect(text).not.toMatch(/[_\u2013\u2014]/);
      expect(text.length).toBeGreaterThan(10);
    }
  });
});

describe("the Scheduling section", () => {
  it("is one registry line for owners and managers, and staff never get it", () => {
    expect(SETTINGS_SECTIONS.find((s) => s.id === "scheduling")).toEqual({ id: "scheduling", href: "/settings/scheduling", label: "Scheduling", roles: ["owner", "manager"] });
    expect(sectionsFor("owner").map((s) => s.id)).toContain("scheduling");
    expect(sectionsFor("manager").map((s) => s.id)).toContain("scheduling");
    expect(sectionsFor("staff")).toEqual([]);
    expect(canOpenSection("staff", "scheduling")).toBe(false);
    expect(canOpenSection("manager", "scheduling")).toBe(true);
  });
});

describe("closing a day that still has booked visits (Q67)", () => {
  it("says how many visits are still booked, and says nothing when none", () => {
    expect(bookedVisitsNote(0)).toBeNull();
    expect(bookedVisitsNote(1)).toBe("1 visit is still booked that day. Move or cancel it.");
    expect(bookedVisitsNote(3)).toBe("3 visits are still booked that day. Move or cancel them.");
  });
  it("links to that day on the calendar", () => {
    expect(dayViewHref("2026-12-25")).toBe("/appointments?view=day&date=2026-12-25");
  });
});
