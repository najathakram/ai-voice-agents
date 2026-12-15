import type { MemberRole } from "@/modules/tenancy/model";
import type { AppointmentRow, AppointmentTypeRow, CalendarLeftover, StaffColor, StaffRow } from "@/modules/scheduling/types";
import { present, type Presented } from "./present";
import { dayOf, type CalendarQuery, type View } from "./range";
import { eventAccessibleName } from "./words";

/** Everything the client screen is given by the server page (plain data only). */
export interface ScreenData {
  role: MemberRole;
  /** When the server built this page (ISO). Drives "is it still in the future". */
  nowIso: string;
  timeZone: string;
  query: CalendarQuery;
  rows: AppointmentRow[];
  truncated: boolean;
  openRows: AppointmentRow[];
  leftovers: CalendarLeftover[];
  staff: StaffRow[];
  types: AppointmentTypeRow[];
  /** contact id -> the name to show (or the phone number when there is no name). */
  customers: Record<string, string>;
  /** contact id -> the phone number as shown (same read, so staff see only what their access allows). */
  phones: Record<string, string>;
}

/** One visit as the screen draws it. */
export interface VisitVM {
  row: AppointmentRow;
  staffName: string;
  staffColor: StaffColor;
  typeName: string;
  customerName: string | null;
  p: Presented;
  customerId: string | null;
  customerPhone: string | null;
  /** The accessible name of its button. */
  name: string;
  /** The needs-a-person card to show for it (never the no_calendar or off cases). */
  leftover: CalendarLeftover | null;
  day: string;
}

export function buildVisits(args: {
  rows: readonly AppointmentRow[];
  data: Pick<ScreenData, "staff" | "types" | "customers" | "phones" | "leftovers" | "timeZone">;
  now: Date;
}): VisitVM[] {
  const { rows, data, now } = args;
  const staff = new Map(data.staff.map((s) => [s.id, s]));
  const types = new Map(data.types.map((t) => [t.id, t]));
  const card = new Map<string, CalendarLeftover>();
  for (const l of data.leftovers) if (l.problem !== "no_calendar" && l.problem !== "off" && !card.has(l.appointmentId)) card.set(l.appointmentId, l);
  return rows.map((row) => {
    const person = staff.get(row.staffId);
    const customerName = row.contactId ? (data.customers[row.contactId] ?? null) : null;
    const p = present(row, now);
    const typeName = types.get(row.appointmentTypeId)?.name ?? "";
    const staffName = person?.name ?? "";
    return {
      row,
      staffName,
      staffColor: person?.color ?? "slate",
      typeName,
      customerName,
      customerId: row.contactId,
      customerPhone: row.contactId ? (data.phones[row.contactId] ?? null) : null,
      p,
      name: eventAccessibleName({ startsAt: row.startsAt, endsAt: row.endsAt, typeName, customerName, staffName }, p, data.timeZone),
      leftover: card.get(row.id) ?? null,
      day: dayOf(row.startsAt, data.timeZone),
    };
  });
}

/** Revoked-calendar banner lines: visits that read "not on Google" because access was withdrawn, per person. */
export function revokedCounts(leftovers: readonly CalendarLeftover[], now: Date): Array<{ staffName: string; count: number }> {
  const by = new Map<string, number>();
  // Only visits still ahead: a past completed or no-show visit has nothing left to put on Google.
  for (const l of leftovers) if (l.problem === "no_calendar" && new Date(l.startsAt).getTime() > now.getTime()) by.set(l.staffName, (by.get(l.staffName) ?? 0) + 1);
  return [...by].map(([staffName, count]) => ({ staffName, count })).sort((a, b) => a.staffName.localeCompare(b.staffName));
}

export function appointmentsHref(q: { view: View; date: string; visitId: string | null }): string {
  const p = new URLSearchParams({ view: q.view, date: q.date });
  if (q.visitId) p.set("v", q.visitId);
  return `/appointments?${p.toString()}`;
}

export const eventButtonId = (visitId: string): string => `appt-event-${visitId}`;
export const openItemButtonId = (visitId: string): string => `appt-open-${visitId}`;
export const MOVE_BUTTON_ID = "appt-move-button";
export const NEW_VISIT_BUTTON_ID = "appt-new-visit-button";

/** The FullCalendar view name for each of ours. */
export const FC_VIEW: Record<View, string> = { day: "timeGridDay", week: "timeGridWeek", month: "dayGridMonth", list: "listWeek" };

export const staffColorVar = (c: StaffColor): string => `var(--appt-staff-${c})`;

/** "9:00 AM" in the zone (a plain clock, no date). */
export function clockLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(iso)).replace(/[  ]/g, " ");
}

/** The seven plain dates of the Sunday-first week that holds `date`. */
export function weekDays(date: string): string[] {
  const t = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
  const start = t - new Date(t).getUTCDay() * 86_400_000;
  return Array.from({ length: 7 }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
}
