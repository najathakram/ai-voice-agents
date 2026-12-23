import { describe, expect, it } from "vitest";
import { eventSentence } from "@/modules/customers/present";
import { calendarStateFor, isActive, isOpenItem, STATUS_LABEL } from "@/modules/scheduling/status";
import { APPOINTMENT_STATUSES, BLOCKING_STATUSES } from "@/modules/scheduling/types";

describe("visit status words", () => {
  it("only a confirmed visit is labelled Booked", () => {
    const booked = APPOINTMENT_STATUSES.filter((s) => STATUS_LABEL[s] === "Booked");
    expect(booked).toEqual(["confirmed"]);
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

describe("P26: what the calendar columns of a visit say", () => {
  const row = { calendarConnectionId: "c1", syncVersion: 5, syncedVersion: 5 as number | null, syncProblem: null as string | null };

  it("an unsynced generation maps to pending, not moved: syncing and never the word Booked", () => {
    expect(calendarStateFor({ ...row, syncedVersion: 4 })).toBe("syncing");
    expect(calendarStateFor({ ...row, syncedVersion: null })).toBe("syncing");
  });

  it("synced, none and needs_person follow the same rules as the database function", () => {
    expect(calendarStateFor(row)).toBe("synced");
    expect(calendarStateFor({ ...row, calendarConnectionId: null })).toBe("none");
    for (const syncProblem of ["edited_in_google", "removed_in_google", "duplicate", "refused", "stale"]) expect(calendarStateFor({ ...row, syncProblem })).toBe("needs_person");
    for (const syncProblem of ["off", "no_calendar"]) expect(calendarStateFor({ ...row, syncedVersion: 1, syncProblem })).toBe("none");
  });
});

