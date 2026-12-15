import { describe, expect, it } from "vitest";
import { customerTitle, dueLabel, eventSentence, formatDay, tenantToday, visitLineTimes } from "@/modules/customers/present";

const ctx = {
  contactLabels: { c1: "(555) 010-0142", c2: "Pat Lee" },
  memberNames: { u1: "Maria" },
};

describe("dueLabel", () => {
  it.each([
    [null, null],
    ["2026-12-09", { text: "Due today", tone: "today" }],
    ["2026-12-04", { text: "Overdue since Dec 4", tone: "overdue" }],
    ["2026-12-12", { text: "Due Dec 12", tone: "later" }],
  ])("%s", (due, want) => {
    expect(dueLabel(due, "2026-12-09")).toEqual(want);
  });
});

describe("tenantToday", () => {
  it("uses the tenant zone, not UTC", () => {
    const now = new Date("2026-12-10T02:30:00Z");
    expect(tenantToday("America/Chicago", now)).toBe("2026-12-09");
    expect(tenantToday("UTC", now)).toBe("2026-12-10");
  });
});

describe("formatDay", () => {
  it("does not shift a plain date", () => {
    expect(formatDay("2026-12-01")).toBe("Dec 1");
  });
});

describe("customerTitle", () => {
  it("shows the number when the name is unknown", () => {
    expect(customerTitle(null, "+15125550142")).toEqual({ title: "(512) 555-0142", nameKnown: false });
    expect(customerTitle("Sam", "+15125550142")).toEqual({ title: "Sam", nameKnown: true });
  });
});

describe("eventSentence", () => {
  it("reads as sentences, with no dashes", () => {
    const lines = [
      eventSentence("stage_changed", { from: "new", to: "contacted" }, ctx),
      eventSentence("next_step_done", {}, ctx),
      eventSentence("merged", { from_id: "c1" }, ctx),
      eventSentence("unmerged", { into_id: "c2" }, ctx),
      eventSentence("assigned", { to_user_id: "u1" }, ctx),
      eventSentence("assigned", { to_user_id: null }, ctx),
      eventSentence("details_changed", { fields: ["name", "phone", "email"] }, ctx),
      eventSentence("details_changed", { created: true, fields: ["phone"] }, ctx),
      eventSentence("next_step_set", { due: "2026-12-12", cleared: false }, ctx),
      eventSentence("next_step_set", { due: null, cleared: true }, ctx),
    ];
    expect(lines).toEqual([
      "Stage changed from New to Contacted",
      "Next step done",
      "Merged with (555) 010-0142",
      "Separated from Pat Lee",
      "Now looked after by Maria",
      "Nobody looks after this job now",
      "Changed name, phone number and email",
      "Customer added",
      "Next step set, due Dec 12",
      "Next step cleared",
    ]);
    for (const l of lines) expect(l).not.toMatch(/[\u2013\u2014]/);
  });

  it("falls back to plain words for unknown meta", () => {
    expect(eventSentence("stage_changed", {}, ctx)).toBe("Stage changed");
    expect(eventSentence("merged", {}, ctx)).toBe("Merged with another customer");
  });
});

describe("visit lines carry the visit's own date and time (Q69)", () => {
  it("says when the visit is, when there is a time, and nothing new when there is none", () => {
    expect(eventSentence("visit_booked", {}, { ...ctx, visitAt: "Dec 20, 8:05 PM" })).toBe("Visit booked for Dec 20, 8:05 PM");
    expect(eventSentence("visit_moved", {}, { ...ctx, visitAt: "Dec 21, 9:00 AM" })).toBe("Visit moved to Dec 21, 9:00 AM");
    expect(eventSentence("visit_cancelled", {}, { ...ctx, visitAt: "Dec 20, 8:05 PM" })).toBe("Visit cancelled for Dec 20, 8:05 PM");
    expect(eventSentence("visit_booked", {}, ctx)).toBe("Visit booked");
    expect(eventSentence("visit_cancelled", {}, { ...ctx, visitAt: null })).toBe("Visit cancelled");
  });

  const ev = (id: string, kind: "visit_booked" | "visit_moved" | "visit_cancelled" | "note", appt: string | null, at: string) => ({
    id,
    kind,
    meta: appt ? { appointment_id: appt } : {},
    createdAt: at,
  });
  const starts = { A1: "2026-12-20T20:00:00Z", A2: "2026-12-22T15:00:00Z" };

  it("a booked line before a later move does not claim the new time; the move line does", () => {
    // Newest first, as the history is read.
    const history = [ev("moved", "visit_moved", "A1", "2026-12-12T11:00:00Z"), ev("booked", "visit_booked", "A1", "2026-12-12T10:00:00Z")];
    expect(visitLineTimes(history, starts)).toEqual({ moved: "2026-12-20T20:00:00Z" });
  });

  it("only the newest of two moves states the time", () => {
    const history = [ev("m2", "visit_moved", "A1", "2026-12-13T11:00:00Z"), ev("m1", "visit_moved", "A1", "2026-12-12T11:00:00Z")];
    expect(visitLineTimes(history, starts)).toEqual({ m2: "2026-12-20T20:00:00Z" });
  });

  it("booked then cancelled with no move keeps both times; a cancel after a move states the time it was cancelled at", () => {
    expect(visitLineTimes([ev("c", "visit_cancelled", "A1", "2026-12-13T00:00:00Z"), ev("b", "visit_booked", "A1", "2026-12-12T00:00:00Z")], starts)).toEqual({
      c: "2026-12-20T20:00:00Z",
      b: "2026-12-20T20:00:00Z",
    });
    expect(
      visitLineTimes([ev("c", "visit_cancelled", "A1", "2026-12-14T00:00:00Z"), ev("m", "visit_moved", "A1", "2026-12-13T00:00:00Z"), ev("b", "visit_booked", "A1", "2026-12-12T00:00:00Z")], starts),
    ).toEqual({ c: "2026-12-20T20:00:00Z", m: "2026-12-20T20:00:00Z" });
  });

  it("another visit's move does not hide this visit's booked time; unknown or missing visits and other lines get none", () => {
    const history = [ev("mB", "visit_moved", "A2", "2026-12-13T00:00:00Z"), ev("bA", "visit_booked", "A1", "2026-12-12T00:00:00Z"), ev("gone", "visit_booked", "ZZ", "2026-12-12T00:00:00Z"), ev("none", "visit_booked", null, "2026-12-12T00:00:00Z"), ev("n", "note", "A1", "2026-12-12T00:00:00Z")];
    expect(visitLineTimes(history, starts)).toEqual({ mB: "2026-12-22T15:00:00Z", bA: "2026-12-20T20:00:00Z" });
  });
});
