/**
 * Scheduling vocabulary. The screens say visit, person and calendar; the database says appointment and staff.
 * Weekdays are 0 = Sunday .. 6 = Saturday everywhere (database, hours rows, slot math).
 */

export const APPOINTMENT_STATUSES = [
  "held",
  "pending_external",
  "confirmed",
  "reconciliation_required",
  "failed",
  "expired",
  "cancelled",
  "completed",
  "no_show",
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/** Statuses that block the person's time (the same list as the exclusion constraint). */
export const BLOCKING_STATUSES: readonly AppointmentStatus[] = ["held", "pending_external", "confirmed", "reconciliation_required"];

export const STAFF_COLORS = ["blue", "slate", "green", "amber", "violet"] as const;
export type StaffColor = (typeof STAFF_COLORS)[number];

/** Why a write was refused or did not complete. Hold errors come from the database; the rest from the engine. */
export const SCHEDULE_ERRORS = [
  "slot_taken",
  "outside_hours",
  "closed_day",
  "in_past",
  "too_soon",
  "too_far",
  "staff_unavailable",
  "invalid",
  "not_found",
  "invalid_state",
  "hold_expired",
  "too_early",
  "changed",
  "has_future_visits",
  "user_in_use",
  "calendar_unavailable",
  "calendar_failed",
  "busy",
  "forbidden",
  "stale_tenant",
  "failed",
] as const;
export type ScheduleError = (typeof SCHEDULE_ERRORS)[number];

export function isScheduleError(v: unknown): v is ScheduleError {
  return typeof v === "string" && (SCHEDULE_ERRORS as readonly string[]).includes(v);
}

export interface StaffRow {
  id: string;
  userId: string | null;
  name: string;
  roleLabel: string | null;
  color: StaffColor;
  active: boolean;
}

export interface AppointmentTypeRow {
  id: string;
  name: string;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minLeadMinutes: number;
  horizonDays: number;
  active: boolean;
}

export interface BusinessHoursRow {
  weekday: number;
  /** "HH:MM:SS" as stored. */
  opens: string;
  closes: string;
}

export interface ClosedDateRow {
  id: string;
  day: string;
  reason: string | null;
}

export type ConnectionStatus = "connected" | "revoked" | "error";

export interface ConnectionRow {
  id: string;
  staffId: string;
  provider: "google";
  providerCalendarId: string;
  accountEmail: string | null;
  status: ConnectionStatus;
  lastCheckedAt: string | null;
  lastErrorCode: string | null;
}

export interface SchedulingSetup {
  staff: StaffRow[];
  types: AppointmentTypeRow[];
  /** staffId -> the type ids that person does. A person with no entry has no restriction recorded. */
  staffTypes: Record<string, string[]>;
  hours: BusinessHoursRow[];
  closedDates: ClosedDateRow[];
  connections: ConnectionRow[];
}

/** What the screen says about a visit's outside calendar. `needs_person` means someone has to look. */
export type CalendarState = "none" | "syncing" | "synced" | "needs_person";

/**
 * A visit whose copy on the outside calendar a person has to look at (P26): the calendar was disconnected
 * (`no_calendar`), the event was edited or deleted by hand, appears twice, or is not catching up. The card says which.
 */
export type CalendarProblem = "edited_in_google" | "removed_in_google" | "duplicate" | "refused" | "stale" | "no_calendar" | "off";

export interface CalendarLeftover {
  appointmentId: string;
  startsAt: string;
  staffId: string;
  staffName: string;
  accountEmail: string | null;
  problem: CalendarProblem;
  /** For `edited_in_google`: the times the event shows in Google Calendar. */
  seenStartsAt: string | null;
  seenEndsAt: string | null;
}

export interface AppointmentRow {
  id: string;
  staffId: string;
  appointmentTypeId: string;
  contactId: string | null;
  leadId: string | null;
  sourceCallId: string | null;
  startsAt: string;
  endsAt: string;
  blockStart: string;
  blockEnd: string;
  status: AppointmentStatus;
  holdExpiresAt: string | null;
  finishedAt: string | null;
  /** What the outside calendar looks like for this visit (derived by the database from the visit's sync columns). */
  calendar: CalendarState;
  /** The outside calendar needs a person (= calendar is needs_person): "Change it in Google Calendar by hand". */
  externalStale: boolean;
  siteAddress: string | null;
  notes: string | null;
  createdByKind: "user" | "receptionist";
  cancelReason: string | null;
  externalConflict: boolean;
  createdAt: string;
}
