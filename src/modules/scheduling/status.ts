import type { AppointmentStatus, CalendarState } from "./types";

/**
 * What a visit's status is called on screen, and which ones are "open items" (something a person has to look at).
 * No screen may say "Booked" for anything but `confirmed` with nothing waiting on the outside calendar.
 */

export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  held: "Tentative",
  pending_external: "Not confirmed yet",
  confirmed: "Booked",
  reconciliation_required: "Needs checking",
  failed: "Could not book",
  expired: "Hold ran out",
  cancelled: "Cancelled",
  completed: "Done",
  no_show: "No show",
};

/** A confirmed visit whose outside calendar is still catching up is "Not confirmed yet", not "Booked". */
export function statusLabel(status: AppointmentStatus, calendarSyncing: boolean): string {
  if (status === "confirmed" && calendarSyncing) return STATUS_LABEL.pending_external;
  return STATUS_LABEL[status];
}

const OPEN_ITEM: ReadonlySet<AppointmentStatus> = new Set<AppointmentStatus>([
  "held",
  "pending_external",
  "reconciliation_required",
  "failed",
  "expired",
]);

/** Tentative, waiting for the calendar, needs checking, could not book, hold ran out; or a booked visit whose calendar is catching up. */
export function isOpenItem(status: AppointmentStatus, calendarSyncing: boolean): boolean {
  return OPEN_ITEM.has(status) || (status === "confirmed" && calendarSyncing);
}

/** Statuses an open-items list loads from the database (a confirmed visit whose calendar is syncing is added by the query). */
export const OPEN_ITEM_STATUSES: readonly AppointmentStatus[] = ["held", "pending_external", "reconciliation_required", "failed", "expired"];

/** Is the visit still counting against the person's time? (Same list as the exclusion constraint.) */
export function isActive(status: AppointmentStatus): boolean {
  return status === "held" || status === "pending_external" || status === "confirmed" || status === "reconciliation_required";
}

// ---------------------------------------------------------------- the outside calendar (P26)

/** The columns of a visit that say whether its copy on the outside calendar has caught up. */
export interface CalendarColumns {
  calendarConnectionId: string | null;
  syncVersion: number;
  syncedVersion: number | null;
  syncProblem: string | null;
}

const NEEDS_PERSON = new Set(["edited_in_google", "removed_in_google", "duplicate", "refused", "stale"]);

/** The same rule as the database function `appointment_calendar_state`: an unsynced generation is `syncing`, never "synced". */
export function calendarStateFor(c: CalendarColumns): CalendarState {
  if (c.syncProblem && NEEDS_PERSON.has(c.syncProblem)) return "needs_person";
  if (c.calendarConnectionId === null) return "none";
  if (c.syncProblem === "off" || c.syncProblem === "no_calendar") return "none";
  return c.syncedVersion !== c.syncVersion ? "syncing" : "synced";
}

/**
 * What a caller is told while the calendar has not caught up. "Booked" and "moved" are said only after the calendar write
 * is recorded (owner answer 4, 2026-12-11); until then these honest words are used. Plain words, no dashes.
 */
export function pendingWords(kind: "confirm" | "move"): string {
  return kind === "confirm" ? "Your request is in; we'll text you when it's confirmed." : "Your new time is reserved; we'll text you when it's confirmed.";
}
