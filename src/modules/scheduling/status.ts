import type { AppointmentStatus } from "./types";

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

/** A confirmed visit whose move is still waiting on the outside calendar is "Not confirmed yet", not "Booked". */
export function statusLabel(status: AppointmentStatus, pendingChange: boolean): string {
  if (status === "confirmed" && pendingChange) return STATUS_LABEL.pending_external;
  return STATUS_LABEL[status];
}

const OPEN_ITEM: ReadonlySet<AppointmentStatus> = new Set<AppointmentStatus>([
  "held",
  "pending_external",
  "reconciliation_required",
  "failed",
  "expired",
]);

/** Tentative, waiting for the calendar, needs checking, could not book, hold ran out; or a move waiting on the calendar. */
export function isOpenItem(status: AppointmentStatus, pendingChange: boolean): boolean {
  return OPEN_ITEM.has(status) || (status === "confirmed" && pendingChange);
}

/** Statuses an open-items list loads from the database (a confirmed visit with a waiting move is filtered in the query). */
export const OPEN_ITEM_STATUSES: readonly AppointmentStatus[] = ["held", "pending_external", "reconciliation_required", "failed", "expired"];

/** Is the visit still counting against the person's time? (Same list as the exclusion constraint.) */
export function isActive(status: AppointmentStatus): boolean {
  return status === "held" || status === "pending_external" || status === "confirmed" || status === "reconciliation_required";
}
