import { describe, expect, it } from "vitest";
import { currentLead, customerNeedsYou, needsFilter } from "@/modules/customers/triage";
import { STAGES, type LeadTriageInput, type Stage } from "@/modules/customers/types";

const TODAY = "2026-12-09";
const lead = (stage: Stage, nextStep: string | null, nextStepDue: string | null): LeadTriageInput => ({ stage, nextStep, nextStepDue });

describe("customerNeedsYou", () => {
  const cases: [string, LeadTriageInput | null, boolean][] = [
    ["no job at all", null, false],
    ["new with no next step", lead("new", null, null), true],
    ["new with a next step and no date", lead("new", "Call back", null), false],
    ["new with a next step due tomorrow", lead("new", "Call back", "2026-12-10"), false],
    ["due today is the boundary and counts", lead("contacted", "Call back", TODAY), true],
    ["due yesterday counts", lead("contacted", "Call back", "2026-12-08"), true],
    ["due tomorrow does not count", lead("contacted", "Call back", "2026-12-10"), false],
    ["contacted with nothing planned is not flagged", lead("contacted", null, null), false],
    ["visit booked, no date", lead("visit_booked", "Visit", null), false],
    ["quoted and overdue", lead("quoted", "Chase quote", "2026-11-30"), true],
    ["won with an overdue step is closed", lead("won", "Send invoice", "2026-11-30"), false],
    ["lost with an overdue step is closed", lead("lost", "Call back", "2026-11-30"), false],
    ["lost and new-like (no step) is closed", lead("lost", null, null), false],
    ["won with no step is closed", lead("won", null, null), false],
  ];
  it.each(cases)("%s", (_label, input, expected) => {
    expect(customerNeedsYou(input, TODAY)).toBe(expected);
  });
});

describe("currentLead", () => {
  const mk = (id: string, stage: Stage, createdAt: string, nextStep: string | null = null, nextStepDue: string | null = null) => ({ id, stage, nextStep, nextStepDue, createdAt });
  it("is null without jobs", () => expect(currentLead([], TODAY)).toBeNull());
  it("prefers an open job over a newer closed one", () => {
    const got = currentLead([mk("a", "quoted", "2026-12-01T00:00:00Z"), mk("b", "won", "2026-12-05T00:00:00Z"), mk("c", "new", "2026-11-01T00:00:00Z")], TODAY);
    expect(got?.id).toBe("a");
  });
  it("falls back to the newest job when all are closed", () => {
    const got = currentLead([mk("a", "won", "2026-12-01T00:00:00Z"), mk("b", "lost", "2026-12-05T00:00:00Z")], TODAY);
    expect(got?.id).toBe("b");
  });
  it("does not depend on input order", () => {
    const rows = [mk("a", "new", "2026-12-01T00:00:00Z", "Call", "2026-12-20"), mk("b", "contacted", "2026-12-02T00:00:00Z", "Call", "2026-12-20")];
    expect(currentLead(rows, TODAY)?.id).toBe("b");
    expect(currentLead([...rows].reverse(), TODAY)?.id).toBe("b");
  });
  describe("more than one open job: the one that most needs attention", () => {
    const older = "2026-11-01T00:00:00Z";
    const newer = "2026-12-02T00:00:00Z";
    it("an overdue next step beats a newer job", () => {
      expect(currentLead([mk("old", "quoted", older, "Chase", "2026-11-30"), mk("new", "contacted", newer, "Call", "2026-12-20")], TODAY)?.id).toBe("old");
    });
    it("an overdue next step beats a job with no next step", () => {
      expect(currentLead([mk("none", "new", newer), mk("late", "quoted", older, "Chase", "2026-12-08")], TODAY)?.id).toBe("late");
    });
    it("no next step beats one that is due today or later", () => {
      expect(currentLead([mk("today", "contacted", newer, "Call", TODAY), mk("none", "new", older)], TODAY)?.id).toBe("none");
    });
    it("among planned jobs the one due soonest comes first", () => {
      expect(currentLead([mk("far", "contacted", newer, "Call", "2026-12-30"), mk("soon", "contacted", older, "Call", "2026-12-12")], TODAY)?.id).toBe("soon");
    });
    it("among overdue jobs the one overdue longest comes first", () => {
      expect(currentLead([mk("a", "contacted", newer, "Call", "2026-12-08"), mk("b", "contacted", older, "Call", "2026-12-01")], TODAY)?.id).toBe("b");
    });
    it("with equal need, the newest job wins", () => {
      expect(currentLead([mk("a", "contacted", older, "Call", "2026-12-20"), mk("b", "contacted", newer, "Call", "2026-12-20")], TODAY)?.id).toBe("b");
      expect(currentLead([mk("a", "new", older), mk("b", "new", newer)], TODAY)?.id).toBe("b");
    });
    it("a closed job never wins, however overdue", () => {
      expect(currentLead([mk("closed", "won", older, "Invoice", "2026-11-01"), mk("open", "new", newer, "Call", "2026-12-20")], TODAY)?.id).toBe("open");
    });
  });
});

describe("needsFilter", () => {
  it("builds a filter over the view columns", () => {
    expect(needsFilter(TODAY)).toBe("and(stage.not.in.(won,lost),or(next_step_due.lte.2026-12-09,and(stage.eq.new,next_step.is.null)))");
  });
  it("rejects anything that is not an ISO date", () => {
    expect(() => needsFilter("2026-12-09,stage.eq.new")).toThrow();
    expect(() => needsFilter("tomorrow")).toThrow();
  });
  it("covers every stage", () => expect(STAGES).toHaveLength(6));
});
