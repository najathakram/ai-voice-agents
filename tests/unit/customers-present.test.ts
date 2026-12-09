import { describe, expect, it } from "vitest";
import { customerTitle, dueLabel, eventSentence, formatDay, tenantToday } from "@/modules/customers/present";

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
