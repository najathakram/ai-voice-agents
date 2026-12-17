import { z } from "zod";
import type { AppointmentTypeRow, BusinessHoursRow, ScheduleError, StaffColor } from "@/modules/scheduling/types";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";

/**
 * The pure rules of the Scheduling settings screen: wording, limits, week shapes. No React, no network, so every
 * line here is unit tested (tests/unit/settings-scheduling.test.ts). The limits repeat the database checks in
 * `staff_save`, `appointment_type_save` and `business_hours_set`; the database stays the judge.
 */

// ---------------------------------------------------------------- people

export const STAFF_NAME_MAX = 80;
export const STAFF_LABEL_MAX = 60;

export const COLOR_LABEL: Record<StaffColor, string> = { blue: "Blue", slate: "Slate", green: "Green", amber: "Amber", violet: "Violet" };

/**
 * One semantic token per colour name (docs/24: no raw colours). No token is violet, so Violet uses the light
 * periwinkle chart-3, which is visibly lighter than Blue (info); a `--staff-violet` token is the follow-up. The colour
 * is always shown next to its name, never alone.
 */
export const COLOR_CLASS: Record<StaffColor, string> = {
  blue: "bg-info",
  slate: "bg-muted-foreground",
  green: "bg-success",
  amber: "bg-warning",
  violet: "bg-chart-3",
};

export interface MemberOption {
  userId: string;
  name: string;
  email: string;
  active: boolean;
}

export interface PersonDraft {
  name: string;
  roleLabel: string;
  color: StaffColor;
  /** "" means not linked. */
  userId: string;
  typeIds: string[];
}

export type PersonField = "name" | "roleLabel";

export function personProblems(d: Pick<PersonDraft, "name" | "roleLabel">): Partial<Record<PersonField, string>> {
  const found: Partial<Record<PersonField, string>> = {};
  if (d.name.trim() === "") found.name = "Enter a name.";
  else if (d.name.trim().length > STAFF_NAME_MAX) found.name = `Use ${STAFF_NAME_MAX} characters or fewer.`;
  if (d.roleLabel.trim().length > STAFF_LABEL_MAX) found.roleLabel = `Use ${STAFF_LABEL_MAX} characters or fewer.`;
  return found;
}

export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}

/** "Does Estimate visit and Site visit", or the plain statement that no restriction is recorded. */
export function visitTypesLine(typeIds: readonly string[] | undefined, types: readonly Pick<AppointmentTypeRow, "id" | "name">[]): string {
  const names = (typeIds ?? []).map((id) => types.find((t) => t.id === id)?.name).filter((n): n is string => Boolean(n));
  if (names.length === 0) return "Can do every visit type.";
  return `Only does: ${names.join(", ")}.`;
}

// ---------------------------------------------------------------- visit types

export const TYPE_NAME_MAX = 80;
export const LIMITS = {
  duration: { min: 15, max: 480 },
  buffer: { min: 0, max: 240 },
  lead: { min: 0, max: 43_200 },
  horizon: { min: 1, max: 180 },
} as const;

export const LEAD_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: "No notice needed" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 120, label: "2 hours" },
  { value: 240, label: "4 hours" },
  { value: 1440, label: "1 day" },
  { value: 2880, label: "2 days" },
  { value: 10_080, label: "1 week" },
];

export interface TypeDraft {
  name: string;
  duration: string;
  before: string;
  after: string;
  /** Minutes, as the value of the select. */
  lead: string;
  horizon: string;
}

export type TypeField = "name" | "duration" | "before" | "after" | "lead" | "horizon";

export const NEW_TYPE_DRAFT: TypeDraft = { name: "", duration: "60", before: "0", after: "0", lead: "120", horizon: "30" };

export function typeToDraft(t: AppointmentTypeRow): TypeDraft {
  return {
    name: t.name,
    duration: String(t.durationMinutes),
    before: String(t.bufferBeforeMinutes),
    after: String(t.bufferAfterMinutes),
    lead: String(t.minLeadMinutes),
    horizon: String(t.horizonDays),
  };
}

/** Whole numbers only: "45" yes, "4.5", "-3", "" and "1e3" no. */
function whole(value: string): number | null {
  return /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : null;
}

export function minutesText(n: number): string {
  if (n === 0) return "0 minutes";
  if (n % 1440 === 0) return n === 1440 ? "1 day" : `${n / 1440} days`;
  if (n % 60 === 0 && n >= 60) return n === 60 ? "1 hour" : `${n / 60} hours`;
  return n === 1 ? "1 minute" : `${n} minutes`;
}

export function typeProblems(d: TypeDraft): Partial<Record<TypeField, string>> {
  const found: Partial<Record<TypeField, string>> = {};
  if (d.name.trim() === "") found.name = "Enter a name.";
  else if (d.name.trim().length > TYPE_NAME_MAX) found.name = `Use ${TYPE_NAME_MAX} characters or fewer.`;
  const check = (field: Exclude<TypeField, "name">, label: string, range: { min: number; max: number }, unit: string) => {
    const n = whole(d[field]);
    if (n === null || n < range.min || n > range.max) found[field] = `${label} must be a whole number from ${range.min} to ${range.max} ${unit}.`;
  };
  check("duration", "Length", LIMITS.duration, "minutes");
  check("before", "Kept free before", LIMITS.buffer, "minutes");
  check("after", "Kept free after", LIMITS.buffer, "minutes");
  check("lead", "Notice needed", LIMITS.lead, "minutes");
  check("horizon", "Days ahead it can be booked", LIMITS.horizon, "days");
  return found;
}

export interface TypeValues {
  name: string;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minLeadMinutes: number;
  horizonDays: number;
}

/** Only call after `typeProblems` found nothing. */
export function typeValues(d: TypeDraft): TypeValues {
  return {
    name: d.name.trim(),
    durationMinutes: Number(d.duration.trim()),
    bufferBeforeMinutes: Number(d.before.trim()),
    bufferAfterMinutes: Number(d.after.trim()),
    minLeadMinutes: Number(d.lead.trim()),
    horizonDays: Number(d.horizon.trim()),
  };
}

export function valuesOfType(t: AppointmentTypeRow): TypeValues {
  return {
    name: t.name,
    durationMinutes: t.durationMinutes,
    bufferBeforeMinutes: t.bufferBeforeMinutes,
    bufferAfterMinutes: t.bufferAfterMinutes,
    minLeadMinutes: t.minLeadMinutes,
    horizonDays: t.horizonDays,
  };
}

export function leadOptions(current: string): Array<{ value: string; label: string }> {
  const list = LEAD_PRESETS.map((p) => ({ value: String(p.value), label: p.label }));
  const n = whole(current);
  if (n !== null && !LEAD_PRESETS.some((p) => p.value === n)) list.push({ value: String(n), label: minutesText(n) });
  return list.sort((a, b) => Number(a.value) - Number(b.value));
}

/** "60 minutes. 15 minutes before and 15 minutes after. Booked at least 2 hours ahead, up to 30 days out." */
export function describeType(t: Pick<AppointmentTypeRow, "durationMinutes" | "bufferBeforeMinutes" | "bufferAfterMinutes" | "minLeadMinutes" | "horizonDays">): string {
  const buffers =
    t.bufferBeforeMinutes === 0 && t.bufferAfterMinutes === 0
      ? "No time kept before or after."
      : `${minutesText(t.bufferBeforeMinutes)} kept before and ${minutesText(t.bufferAfterMinutes)} after.`;
  const lead = t.minLeadMinutes === 0 ? "No notice needed" : `Booked at least ${minutesText(t.minLeadMinutes)} ahead`;
  return `${minutesText(t.durationMinutes)}. ${buffers} ${lead}, up to ${t.horizonDays} ${t.horizonDays === 1 ? "day" : "days"} out.`;
}

// ---------------------------------------------------------------- opening hours

/** Monday first, the way a week is read. Weekday numbers are the database's: 0 = Sunday. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
export const WEEKDAY_NAME = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const STANDARD_OPENS = "08:00";
export const STANDARD_CLOSES = "17:00";
export const STANDARD_LABEL = "Standard hours: Monday to Friday, 8 am to 5 pm";
export const LATEST_CLOSE_HHMM = "23:59";

export interface DayDraft {
  weekday: number;
  open: boolean;
  /** "HH:MM". A closed day keeps times so ticking it open starts from something sensible. */
  opens: string;
  closes: string;
}

export interface HoursEntry {
  weekday: number;
  opens: string;
  closes: string;
}

/** "08:00:00" or "08:00" as "08:00". */
export function clock(value: string): string {
  return value.slice(0, 5);
}

export function weekFromRows(rows: readonly BusinessHoursRow[] | readonly HoursEntry[]): DayDraft[] {
  return WEEK_ORDER.map((weekday) => {
    const row = rows.find((r) => r.weekday === weekday);
    return row
      ? { weekday, open: true, opens: clock(row.opens), closes: clock(row.closes) }
      : { weekday, open: false, opens: STANDARD_OPENS, closes: STANDARD_CLOSES };
  });
}

export function standardWeek(): DayDraft[] {
  return WEEK_ORDER.map((weekday) => ({ weekday, open: weekday >= 1 && weekday <= 5, opens: STANDARD_OPENS, closes: STANDARD_CLOSES }));
}

/** What `business_hours_set` takes: open days only, sorted by weekday. */
export function hoursPayload(days: readonly DayDraft[]): HoursEntry[] {
  return days
    .filter((d) => d.open)
    .map((d) => ({ weekday: d.weekday, opens: d.opens, closes: d.closes }))
    .sort((a, b) => a.weekday - b.weekday);
}

/** Two weeks are the same when the same days are open at the same times (closed days' times do not count). */
export function hoursKey(days: readonly DayDraft[]): string {
  return hoursPayload(days)
    .map((h) => `${h.weekday}@${h.opens}-${h.closes}`)
    .join("|");
}

export function openDayCount(days: readonly DayDraft[]): number {
  return days.filter((d) => d.open).length;
}

/** A message per weekday that is open with times the database would refuse. */
export function hoursProblems(days: readonly DayDraft[]): Record<number, string> {
  const found: Record<number, string> = {};
  for (const d of days) {
    if (!d.open) continue;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(d.opens) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.closes)) {
      found[d.weekday] = `Enter an opening and a closing time for ${WEEKDAY_NAME[d.weekday]}.`;
    } else if (d.opens >= d.closes) {
      found[d.weekday] = `${WEEKDAY_NAME[d.weekday]} must close after it opens.`;
    } else if (d.closes > LATEST_CLOSE_HHMM) {
      found[d.weekday] = `${WEEKDAY_NAME[d.weekday]} must close by 11:59 pm.`;
    }
  }
  return found;
}

const PreviousHours = z.array(z.object({ weekday: z.number().int().min(0).max(6), opens: z.string(), closes: z.string() }));

/** The `previous` week a save returns, for Undo. Null when it is not in the expected shape (then Undo is not offered). */
export function parsePreviousHours(data: unknown): HoursEntry[] | null {
  const r = PreviousHours.safeParse(data);
  if (!r.success) return null;
  return r.data.map((h) => ({ weekday: h.weekday, opens: clock(h.opens), closes: clock(h.closes) }));
}

/** "8:00 am" from "08:00". */
export function clockLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) return hhmm;
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

// ---------------------------------------------------------------- closed days

export const CLOSED_REASON_MAX = 120;

/** The tenant's calendar day ("2026-12-11") for an instant. */
export function dayInZone(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isRealDay(day: string): boolean {
  const m = DAY_RE.exec(day);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** "Fri, Dec 25, 2026" for a plain date, the same on server and browser (UTC, no zone shift). */
export function dayLabel(day: string): string {
  const m = DAY_RE.exec(day);
  if (!m) return day;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(date);
}

/** Days still closed once the ones removed on this screen are taken out; the refreshed list lags the request. */
export function closedDaysNow(days: readonly string[], gone: ReadonlySet<string>): string[] {
  return days.filter((d) => !gone.has(d));
}

/** What closing a day says about visits still booked on it. Null when there are none. */
export function bookedVisitsNote(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? "1 visit is still booked that day. Move or cancel it." : `${count} visits are still booked that day. Move or cancel them.`;
}

/** The calendar's day view for a plain date. */
export function dayViewHref(day: string): string {
  return `/appointments?view=day&date=${day}`;
}

export function closedDayProblem(day: string, reason: string, existing: readonly string[], today: string): string | null {
  if (day.trim() === "" || !isRealDay(day)) return "Pick the day you will be closed.";
  if (day < today) return "Pick today or a later day.";
  if (existing.includes(day)) return "That day is already closed.";
  if (reason.trim().length > CLOSED_REASON_MAX) return `Use ${CLOSED_REASON_MAX} characters or fewer for the reason.`;
  return null;
}

// ---------------------------------------------------------------- words

export const SETTINGS_SAVED = {
  personAdded: (name: string) => `${name} was added.`,
  personSaved: (name: string) => `${name} was saved.`,
  personOff: (name: string) => `${name} was deactivated.`,
  personOn: (name: string) => `${name} was reactivated.`,
  typeAdded: (name: string) => `${name} was added.`,
  typeSaved: (name: string) => `${name} was saved.`,
  typeOff: (name: string) => `${name} was turned off.`,
  typeOn: (name: string) => `${name} was turned on.`,
  hoursSaved: "Opening hours saved.",
  hoursStandard: "Standard hours saved.",
  closedAdded: (label: string) => `${label} is now a closed day.`,
  closedRemoved: (label: string) => `${label} is no longer a closed day.`,
  undone: "Put back.",
} as const;

/** Every refusal in plain words. `name` is the person or visit type the action was about. */
export function settingsMessage(code: ScheduleError, name?: string): string {
  const who = name && name.trim() !== "" ? name : "This person";
  switch (code) {
    case "has_future_visits":
      return `${who} has visits coming up, so they cannot be deactivated yet. Move or cancel those visits first.`;
    case "user_in_use":
      return "That team member is already linked to another person. Pick someone else, or unlink them there first.";
    case "invalid":
      return "Something in the form is not right. Check the fields and try again.";
    case "not_found":
      return "That no longer exists. Reload the page to see the latest.";
    case "forbidden":
      return "Only owners and managers can change scheduling settings.";
    case "stale_tenant":
      return STALE_TENANT_TEXT;
    default:
      return "That did not save. Try again.";
  }
}
