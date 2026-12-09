import { describe, expect, it } from "vitest";
import { eventSentence } from "@/modules/customers/present";
import { isActive, isOpenItem, statusLabel } from "@/modules/scheduling/status";
import { APPOINTMENT_STATUSES, BLOCKING_STATUSES } from "@/modules/scheduling/types";

describe("visit status words", () => {
  it("only a confirmed visit with nothing waiting is Booked", () => {
    const booked = APPOINTMENT_STATUSES.filter((s) => statusLabel(s, false) === "Booked");
    expect(booked).toEqual(["confirmed"]);
    expect(statusLabel("confirmed", true)).toBe("Not confirmed yet");
  });

  it("open items are the ones a person must look at", () => {
    expect(APPOINTMENT_STATUSES.filter((s) => isOpenItem(s, false))).toEqual(["held", "pending_external", "reconciliation_required", "failed", "expired"]);
    expect(isOpenItem("confirmed", true)).toBe(true);
    expect(isOpenItem("confirmed", false)).toBe(false);
  });

  it("the blocking list matches isActive", () => {
    expect(APPOINTMENT_STATUSES.filter(isActive)).toEqual([...BLOCKING_STATUSES].sort((a, b) => APPOINTMENT_STATUSES.indexOf(a) - APPOINTMENT_STATUSES.indexOf(b)));
  });

  it("the customer history has a sentence for each visit event", () => {
    const ctx = { memberNames: {}, contactLabels: {} };
    expect(eventSentence("visit_booked", {}, ctx)).toBe("Visit booked");
    expect(eventSentence("visit_moved", {}, ctx)).toBe("Visit moved");
    expect(eventSentence("visit_cancelled", {}, ctx)).toBe("Visit cancelled");
  });
});
