/**
 * The calendar screen's URL state and date ranges. Pure: no React, no server imports.
 * Every day is a plain "YYYY-MM-DD" in the tenant time zone; ranges are UTC instants, [from, to).
 * Weeks start on Sunday (weekday 0, as in scheduling).
 */

export type View = "day" | "week" | "month" | "list";
export interface CalendarQuery {
  view: View;
  date: string;
  visitId: string | null;
}

const VIEWS: readonly View[] = ["day", "week", "month", "list"];
const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? undefined : v; // a repeated parameter is ambiguous: treat it as bad
}

/** The UTC milliseconds of a plain date at 00:00 UTC, or null when it is not a real date. */
function utcOf(date: string): number | null {
  const m = DATE_RE.exec(date);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? t : null;
}

const plain = (t: number): string => new Date(t).toISOString().slice(0, 10);
const addDays = (date: string, n: number): string => plain((utcOf(date) as number) + n * DAY_MS);
const weekday = (date: string): number => new Date(utcOf(date) as number).getUTCDay();
const weekStart = (date: string): string => addDays(date, -weekday(date));

function partsIn(ms: number, timeZone: string): Record<string, number> {
  const out: Record<string, number> = {};
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(ms));
  for (const p of parts) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

/** How far the zone's wall clock is ahead of UTC at this instant, in ms. */
function offsetAt(ms: number, timeZone: string): number {
  const p = partsIn(ms, timeZone);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ms / 1000) * 1000;
}

/** The instant a plain date starts in the zone (local midnight). */
function startOfDay(date: string, timeZone: string): number {
  const local = utcOf(date) as number;
  let guess = local - offsetAt(local, timeZone);
  guess = local - offsetAt(guess, timeZone);
  return guess;
}

export function todayIn(timeZone: string, now: Date): string {
  const p = partsIn(now.getTime(), timeZone);
  return plain(Date.UTC(p.year!, p.month! - 1, p.day!));
}

export function dayOf(iso: string, timeZone: string): string {
  return todayIn(timeZone, new Date(iso));
}

export function parseQuery(sp: Record<string, string | string[] | undefined>, timeZone: string, now: Date): CalendarQuery {
  const rawView = first(sp.view);
  const view: View = VIEWS.includes(rawView as View) ? (rawView as View) : "week";
  const rawDate = first(sp.date);
  const date = rawDate !== undefined && utcOf(rawDate) !== null ? rawDate : todayIn(timeZone, now);
  const rawId = first(sp.v);
  return { view, date, visitId: rawId !== undefined && ID_RE.test(rawId) ? rawId : null };
}

/** The first and the one-past-last day (plain dates) a view shows. Month is a 6 row grid. */
function span(view: View, date: string): { start: string; end: string } {
  if (view === "day") return { start: date, end: addDays(date, 1) };
  if (view === "month") {
    const start = weekStart(`${date.slice(0, 7)}-01`);
    return { start, end: addDays(start, 42) };
  }
  const start = weekStart(date);
  return { start, end: addDays(start, 7) };
}

export function rangeFor(view: View, date: string, timeZone: string): { from: string; to: string } {
  const { start, end } = span(view, date);
  return { from: new Date(startOfDay(start, timeZone)).toISOString(), to: new Date(startOfDay(end, timeZone)).toISOString() };
}

export function shiftDate(view: View, date: string, dir: -1 | 1): string {
  if (view === "day") return addDays(date, dir);
  if (view === "week" || view === "list") return addDays(date, 7 * dir);
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1 + dir;
  const d = Number(date.slice(8, 10));
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return plain(Date.UTC(y, m, Math.min(d, last)));
}

function fmt(date: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts }).format(new Date(utcOf(date) as number));
}

/** "Dec 5-11" (week and list), "Wed, Dec 8" (day), "December" (month); ", 2027" is added only for another year. */
export function rangeLabel(view: View, date: string, thisYear: string): string {
  // Short enough for one line on a phone: the year is said only when it is not the current one.
  const year = (d: string) => (d.slice(0, 4) === thisYear ? "" : `, ${d.slice(0, 4)}`);
  if (view === "day") return `${fmt(date, { weekday: "short", month: "short", day: "numeric" })}${year(date)}`;
  if (view === "month") return `${fmt(date, { month: "long" })}${year(date).replace(",", "")}`;
  const a = weekStart(date);
  const b = addDays(a, 6);
  if (a.slice(0, 4) !== b.slice(0, 4)) return `${fmt(a, { month: "short", day: "numeric", year: "numeric" })} - ${fmt(b, { month: "short", day: "numeric", year: "numeric" })}`;
  if (a.slice(5, 7) !== b.slice(5, 7)) return `${fmt(a, { month: "short", day: "numeric" })} - ${fmt(b, { month: "short", day: "numeric" })}${year(a)}`;
  return `${fmt(a, { month: "short", day: "numeric" })}-${fmt(b, { day: "numeric" })}${year(a)}`;
}
