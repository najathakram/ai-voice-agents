import { describe, expect, it } from "vitest";
import { present } from "@/components/appointments/present";
import type { AppointmentStatus, CalendarState } from "@/modules/scheduling/types";

const NOW = new Date("2027-03-10T15:00:00Z");
const FUTURE = "2027-03-12T15:00:00Z";
const PAST = "2027-03-09T15:00:00Z";

const row = (status: AppointmentStatus, calendar: CalendarState, startsAt = FUTURE) => present({ status, calendar, startsAt }, NOW);

describe("present: one row per state", () => {
  it("held", () => {
    expect(row("held", "none")).toMatchObject({ label: "Tentative", line: "Waiting for the customer's yes", style: "dashed", group: "pending", movable: true });
  });

  it("pending_external", () => {
    expect(row("pending_external", "syncing")).toMatchObject({ label: "Not confirmed yet", line: "Waiting for Google Calendar", style: "striped", group: "pending", movable: false });
  });

  it("confirmed and syncing is Not confirmed yet, never Booked", () => {
    expect(row("confirmed", "syncing")).toMatchObject({ label: "Not confirmed yet", line: "Updating Google Calendar", style: "striped", group: "pending", movable: true });
  });

  it("confirmed and synced", () => {
    expect(row("confirmed", "synced")).toMatchObject({ label: "Booked", line: null, drawerLine: "On Google Calendar", style: "solid", group: "booked", movable: true });
  });

  it("confirmed and none", () => {
    expect(row("confirmed", "none")).toMatchObject({ label: "Booked", line: null, drawerLine: "Not on Google Calendar", style: "solid", group: "booked", movable: true });
  });

  it("confirmed and needs_person", () => {
    expect(row("confirmed", "needs_person")).toMatchObject({ label: "Needs checking", line: "Google Calendar needs you", style: "alert", group: "needs_person", movable: false });
  });

  it("reconciliation_required", () => {
    expect(row("reconciliation_required", "needs_person")).toMatchObject({ label: "Needs checking", style: "alert", group: "needs_person", movable: false });
    expect(row("reconciliation_required", "none").label).toBe("Needs checking");
  });

  it("failed and expired are open items that need a person", () => {
    expect(row("failed", "none")).toMatchObject({ label: "Could not book", group: "needs_person", movable: false });
    expect(row("expired", "none")).toMatchObject({ label: "Hold ran out", group: "needs_person", movable: false });
  });

  it("completed and no_show are muted and not movable", () => {
    expect(row("completed", "synced")).toMatchObject({ label: "Done", style: "muted", group: "booked", movable: false });
    expect(row("no_show", "none")).toMatchObject({ label: "No show", style: "muted", group: "booked", movable: false });
  });
});

describe("present: movable", () => {
  it("a past visit is not movable", () => {
    expect(row("confirmed", "synced", PAST).movable).toBe(false);
    expect(row("held", "none", PAST).movable).toBe(false);
  });
  it("a visit that starts exactly now is not movable", () => {
    expect(row("confirmed", "synced", NOW.toISOString()).movable).toBe(false);
  });
  it("needs_person is not movable", () => {
    expect(row("confirmed", "needs_person").movable).toBe(false);
  });
});

describe("present: Booked is only for confirmed with synced or none", () => {
  const statuses: AppointmentStatus[] = ["held", "pending_external", "confirmed", "reconciliation_required", "failed", "expired", "cancelled", "completed", "no_show"];
  const states: CalendarState[] = ["none", "syncing", "synced", "needs_person"];
  for (const s of statuses) {
    for (const c of states) {
      it(`${s} + ${c}`, () => {
        const p = row(s, c);
        const bookable = s === "confirmed" && (c === "synced" || c === "none");
        expect(p.label === "Booked").toBe(bookable);
      });
    }
  }
});
