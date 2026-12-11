import { STATUS_LABEL } from "@/modules/scheduling/status";
import type { AppointmentStatus, CalendarState } from "@/modules/scheduling/types";

/**
 * What a visit looks like on the calendar: one pure function from the database's own words to the label, the
 * second line, the way it is drawn and whether it may be moved. "Booked" is only said for a confirmed visit whose
 * outside calendar has caught up or is not used (calendar synced or none).
 */

export type EventStyle = "dashed" | "striped" | "solid" | "alert" | "muted";
export type EventGroup = "pending" | "booked" | "needs_person";
export interface Presented {
  label: string;
  line: string | null;
  drawerLine: string | null;
  style: EventStyle;
  group: EventGroup;
  movable: boolean;
}

export const NOT_CONFIRMED = STATUS_LABEL.pending_external;

export function present(v: { status: AppointmentStatus; calendar: CalendarState; startsAt: string }, now: Date): Presented {
  const future = Date.parse(v.startsAt) > now.getTime();
  const movable = (v.status === "held" || v.status === "confirmed") && v.calendar !== "needs_person" && future;
  const base = { drawerLine: null, movable } as const;

  switch (v.status) {
    case "held":
      return { ...base, label: STATUS_LABEL.held, line: "Waiting for the customer's yes", style: "dashed", group: "pending" };
    case "pending_external":
      return { ...base, label: NOT_CONFIRMED, line: "Waiting for Google Calendar", style: "striped", group: "pending" };
    case "reconciliation_required":
      return { ...base, label: STATUS_LABEL.reconciliation_required, line: "Google Calendar needs you", style: "alert", group: "needs_person" };
    case "failed":
      return { ...base, label: STATUS_LABEL.failed, line: null, style: "alert", group: "needs_person" };
    case "expired":
      return { ...base, label: STATUS_LABEL.expired, line: null, style: "muted", group: "needs_person" };
    case "completed":
    case "no_show":
    case "cancelled":
      return { ...base, label: STATUS_LABEL[v.status], line: null, style: "muted", group: "booked" };
    case "confirmed":
      if (v.calendar === "needs_person") return { ...base, label: STATUS_LABEL.reconciliation_required, line: "Google Calendar needs you", style: "alert", group: "needs_person" };
      if (v.calendar === "syncing") return { ...base, label: NOT_CONFIRMED, line: "Updating Google Calendar", style: "striped", group: "pending" };
      return {
        ...base,
        label: STATUS_LABEL.confirmed,
        line: null,
        drawerLine: v.calendar === "synced" ? "On Google Calendar" : "Not on Google Calendar",
        style: "solid",
        group: "booked",
      };
  }
}
