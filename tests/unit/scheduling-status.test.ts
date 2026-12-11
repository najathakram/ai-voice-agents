import { describe, expect, it } from "vitest";
import { eventSentence } from "@/modules/customers/present";
import { calendarStateFor, isActive, isOpenItem, pendingWords, statusLabel } from "@/modules/scheduling/status";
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

describe("P26: what the calendar columns of a visit say", () => {
  const row = { calendarConnectionId: "c1", syncVersion: 5, syncedVersion: 5 as number | null, syncProblem: null as string | null };

  it("an unsynced generation maps to pending, not moved: syncing, with the pending words and never the word Booked", () => {
    expect(calendarStateFor({ ...row, syncedVersion: 4 })).toBe("syncing");
    expect(calendarStateFor({ ...row, syncedVersion: null })).toBe("syncing");
    expect(statusLabel("confirmed", calendarStateFor({ ...row, syncedVersion: 4 }) === "syncing")).toBe("Not confirmed yet");
    expect(pendingWords("confirm")).toBe("Your request is in; we'll text you when it's confirmed.");
    expect(pendingWords("move")).toBe("Your new time is reserved; we'll text you when it's confirmed.");
    expect(`${pendingWords("confirm")} ${pendingWords("move")}`).not.toMatch(/[\u2013\u2014]/); // plain words, no en or em dashes
  });

  it("synced, none and needs_person follow the same rules as the database function", () => {
    expect(calendarStateFor(row)).toBe("synced");
    expect(calendarStateFor({ ...row, calendarConnectionId: null })).toBe("none");
    for (const syncProblem of ["edited_in_google", "removed_in_google", "duplicate", "refused", "stale"]) expect(calendarStateFor({ ...row, syncProblem })).toBe("needs_person");
    for (const syncProblem of ["off", "no_calendar"]) expect(calendarStateFor({ ...row, syncedVersion: 1, syncProblem })).toBe("none");
  });
});

