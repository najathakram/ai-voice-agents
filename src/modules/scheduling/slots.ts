import { Temporal } from "temporal-polyfill";

/**
 * Free times for a visit, worked out in the tenant time zone with temporal-polyfill. Pure: no database, no clock
 * (`now` is passed in). The database stays the judge (`appointment_slot_error` and the exclusion constraint);
 * everything offered here must also be accepted there, and the unit tests hold the two to the same rules.
 *
 * Rules, in the order the database applies them:
 *  - the visit lies inside that local day's opening hours (a weekday with no row, or a closed date, is closed);
 *  - it starts after `now`, and (when applyLeadTime) not before now + the type's minimum lead;
 *  - it starts no later than now + horizon days (24 hour days);
 *  - its blocked time (visit plus buffers) overlaps nothing busy for that person. Half-open intervals: a block
 *    that only touches another is fine. Outside busy times are treated as blocks too.
 *
 * Candidate starts step in REAL minutes from the opening instant, so a 2 am to 3 am gap simply has no slots in
 * it and the repeated hour of a fall-back day offers its real, elapsed time twice.
 */

export interface HoursRow {
  /** 0 = Sunday .. 6 = Saturday */
  weekday: number;
  /** "HH:MM" or "HH:MM:SS" */
  opens: string;
  closes: string;
}

export interface SlotType {
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minLeadMinutes: number;
  horizonDays: number;
}

export interface BusyBlock {
  staffId: string;
  /** UTC instants, ISO 8601. The blocked time (a visit's buffers are already in). */
  start: string;
  end: string;
  source: "visit" | "external";
  appointmentId?: string;
}

type Instant = string | Date;

export interface SlotInput {
  timeZone: string;
  hours: readonly HoursRow[];
  /** Local dates, YYYY-MM-DD. */
  closedDates: readonly string[];
  type: SlotType;
  /** Ids of the people who can do this kind of visit. */
  staff: readonly string[];
  busy: readonly BusyBlock[];
  now: Instant;
  from: Instant;
  to: Instant;
  stepMinutes?: number;
  /** false for a member booking (same day is fine), true for the receptionist. */
  applyLeadTime: boolean;
  /** Set by the reader when some person's outside calendar could not be read: their busy times are missing. */
  externalUnavailable?: boolean;
}

/** Free times plus what the caller must say about them. */
export interface SlotsReport {
  slots: SlotsByStaff;
  /** An outside calendar could not be read: these times were checked against our own records only. */
  externalUnavailable: boolean;
  /** Stored hours rows that were skipped as unusable. */
  hoursProblems: HoursProblem[];
}

export interface NextSlotsReport {
  slots: StaffSlot[];
  externalUnavailable: boolean;
  hoursProblems: HoursProblem[];
}

export type SlotsByStaff = Record<string, string[]>;
export interface StaffSlot {
  staffId: string;
  start: string;
}

const MIN = 60_000;

function ms(v: Instant): number {
  return typeof v === "string" ? Date.parse(v) : v.getTime();
}

function iso(valueMs: number): string {
  return new Date(valueMs).toISOString();
}

/** Overnight hours are not supported: a day must close by this time and open before it closes (same as the database). */
const LATEST_CLOSE = Temporal.PlainTime.from("23:59");

export interface HoursProblem {
  weekday: number;
  opens: string;
  closes: string;
  reason: "unreadable" | "not_before_close" | "closes_after_2359" | "bad_weekday";
}

/** Splits stored hours into usable rows and problems. Never throws: a bad row is skipped and reported. */
function readHours(hours: readonly HoursRow[]): {
  good: Map<number, { opens: Temporal.PlainTime; closes: Temporal.PlainTime }>;
  problems: HoursProblem[];
} {
  const good = new Map<number, { opens: Temporal.PlainTime; closes: Temporal.PlainTime }>();
  const problems: HoursProblem[] = [];
  for (const h of hours) {
    const problem = (reason: HoursProblem["reason"]) => problems.push({ weekday: h.weekday, opens: String(h.opens), closes: String(h.closes), reason });
    if (!Number.isInteger(h.weekday) || h.weekday < 0 || h.weekday > 6) {
      problem("bad_weekday");
      continue;
    }
    let opens: Temporal.PlainTime;
    let closes: Temporal.PlainTime;
    try {
      opens = Temporal.PlainTime.from(h.opens);
      closes = Temporal.PlainTime.from(h.closes);
    } catch {
      problem("unreadable");
      continue;
    }
    if (Temporal.PlainTime.compare(opens, closes) >= 0) {
      problem("not_before_close");
      continue;
    }
    if (Temporal.PlainTime.compare(closes, LATEST_CLOSE) > 0) {
      problem("closes_after_2359");
      continue;
    }
    good.set(h.weekday, { opens, closes });
  }
  return { good, problems };
}

function hoursByWeekday(hours: readonly HoursRow[]): Map<number, { opens: Temporal.PlainTime; closes: Temporal.PlainTime }> {
  return readHours(hours).good;
}

/** Stored hours rows the slot math cannot use (it skips them): for the settings screen to show. */
export function hoursProblems(hours: readonly HoursRow[]): HoursProblem[] {
  return readHours(hours).problems;
}

/** Sunday = 0 (Temporal counts Monday = 1 .. Sunday = 7). */
function weekdayOf(date: Temporal.PlainDate): number {
  return date.dayOfWeek % 7;
}

function localInstant(date: Temporal.PlainDate, time: Temporal.PlainTime, tz: string): number {
  return date.toZonedDateTime({ timeZone: tz, plainTime: time }).epochMilliseconds;
}

function blockOf(startMs: number, type: SlotType): { start: number; end: number } {
  return {
    start: startMs - type.bufferBeforeMinutes * MIN,
    end: startMs + (type.durationMinutes + type.bufferAfterMinutes) * MIN,
  };
}

function busyFor(busy: readonly BusyBlock[], staffId: string): Array<{ start: number; end: number; block: BusyBlock }> {
  const out: Array<{ start: number; end: number; block: BusyBlock }> = [];
  for (const b of busy) {
    if (b.staffId !== staffId) continue;
    const s = Date.parse(b.start);
    const e = Date.parse(b.end);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) out.push({ start: s, end: e, block: b });
  }
  return out;
}

/** Candidate starts, in time order, that satisfy the time rules (hours, closed days, now, lead, horizon, range). */
function* candidateStarts(input: SlotInput): Generator<number> {
  const tz = input.timeZone;
  const step = (input.stepMinutes ?? 30) * MIN;
  if (step <= 0) throw new RangeError("stepMinutes must be positive");
  const nowMs = ms(input.now);
  const fromMs = ms(input.from);
  const horizonEnd = nowMs + input.type.horizonDays * 24 * 60 * MIN;
  const lastStart = Math.min(ms(input.to) - 1, horizonEnd);
  const earliest = Math.max(fromMs, input.applyLeadTime ? nowMs + input.type.minLeadMinutes * MIN : nowMs + 1);
  if (lastStart < earliest) return;

  const weekdays = hoursByWeekday(input.hours);
  const closed = new Set(input.closedDates);
  const duration = input.type.durationMinutes * MIN;

  let date = Temporal.Instant.fromEpochMilliseconds(earliest).toZonedDateTimeISO(tz).toPlainDate();
  const lastDate = Temporal.Instant.fromEpochMilliseconds(lastStart).toZonedDateTimeISO(tz).toPlainDate();
  for (; Temporal.PlainDate.compare(date, lastDate) <= 0; date = date.add({ days: 1 })) {
    if (closed.has(date.toString())) continue;
    const row = weekdays.get(weekdayOf(date));
    if (!row) continue;
    const open = localInstant(date, row.opens, tz);
    const close = localInstant(date, row.closes, tz);
    // First grid point at or after `earliest`, counted from the opening instant.
    const firstIndex = earliest > open ? Math.ceil((earliest - open) / step) : 0;
    for (let t = open + firstIndex * step; t + duration <= close; t += step) {
      if (t > lastStart) return;
      yield t;
    }
  }
}

function isFree(blocks: Array<{ start: number; end: number }>, block: { start: number; end: number }): boolean {
  return !blocks.some((b) => b.start < block.end && block.start < b.end);
}

/** Free start times per person, ascending, as ISO UTC strings. People with no free time get an empty list. */
export function computeSlots(input: SlotInput): SlotsByStaff {
  const result: SlotsByStaff = {};
  const perStaff = new Map<string, Array<{ start: number; end: number }>>();
  for (const id of input.staff) {
    result[id] = [];
    perStaff.set(id, busyFor(input.busy, id));
  }
  for (const t of candidateStarts(input)) {
    const block = blockOf(t, input.type);
    for (const id of input.staff) {
      if (isFree(perStaff.get(id)!, block)) result[id]!.push(iso(t));
    }
  }
  return result;
}

export function computeSlotsReport(input: SlotInput): SlotsReport {
  return { slots: computeSlots(input), externalUnavailable: input.externalUnavailable === true, hoursProblems: hoursProblems(input.hours) };
}

export function nextFreeSlotsReport(input: SlotInput, count: number): NextSlotsReport {
  return { slots: nextFreeSlots(input, count), externalUnavailable: input.externalUnavailable === true, hoursProblems: hoursProblems(input.hours) };
}

/** The earliest `count` free times across everyone, soonest first (ties in the order of `input.staff`). */
export function nextFreeSlots(input: SlotInput, count: number): StaffSlot[] {
  const out: StaffSlot[] = [];
  if (count <= 0) return out;
  const perStaff = new Map<string, Array<{ start: number; end: number }>>();
  for (const id of input.staff) perStaff.set(id, busyFor(input.busy, id));
  for (const t of candidateStarts(input)) {
    const block = blockOf(t, input.type);
    for (const id of input.staff) {
      if (isFree(perStaff.get(id)!, block)) {
        out.push({ staffId: id, start: iso(t) });
        if (out.length >= count) return out;
      }
    }
  }
  return out;
}

export interface ConflictExplanation {
  /** The busy blocks that overlap the requested block, for naming the other visit or the outside event. */
  conflicts: BusyBlock[];
  /** The person's next free times after the requested start. */
  nextForStaff: string[];
  /** Other people who are free at exactly the requested start. */
  freeAtThatTime: string[];
  /** An outside calendar could not be read, so the suggestions come from our own records only. */
  externalUnavailable: boolean;
}

/**
 * Why a time is taken and what to offer instead. `from`/`to` of the input are ignored: suggestions look forward
 * from `start` to the end of the horizon.
 */
export function explainConflict(
  input: Omit<SlotInput, "from" | "to">,
  request: { staffId: string; start: string; suggestions?: number },
): ConflictExplanation {
  const startMs = Date.parse(request.start);
  const block = blockOf(startMs, input.type);
  const conflicts = busyFor(input.busy, request.staffId)
    .filter((b) => b.start < block.end && block.start < b.end)
    .map((b) => b.block);

  const horizonEnd = ms(input.now) + input.type.horizonDays * 24 * 60 * MIN;
  const forward: SlotInput = { ...input, staff: [request.staffId], from: iso(startMs + 1), to: iso(horizonEnd + 1) };
  const nextForStaff = nextFreeSlots(forward, request.suggestions ?? 3).map((s) => s.start);

  // Other people free at this very start: ask the time rules about that single minute, then check each person.
  const freeAtThatTime: string[] = [];
  const others = input.staff.filter((id) => id !== request.staffId);
  const probe: SlotInput = { ...input, staff: others, from: iso(startMs), to: iso(startMs + 1), stepMinutes: 1 };
  const first = candidateStarts(probe).next();
  if (!first.done && first.value === startMs) {
    for (const id of others) {
      if (isFree(busyFor(input.busy, id), block)) freeAtThatTime.push(id);
    }
  }
  return { conflicts, nextForStaff, freeAtThatTime, externalUnavailable: input.externalUnavailable === true };
}

/**
 * The database's own wall-clock test for a visit, reproduced for the unit tests: both ends on the same local
 * day, inside that weekday's hours, not a closed date. (Used to prove every offered slot would be accepted.)
 */
export function insideOpeningHours(
  input: Pick<SlotInput, "timeZone" | "hours" | "closedDates" | "type">,
  startMs: number,
): boolean {
  const tz = input.timeZone;
  const start = Temporal.Instant.fromEpochMilliseconds(startMs).toZonedDateTimeISO(tz);
  const end = Temporal.Instant.fromEpochMilliseconds(startMs + input.type.durationMinutes * MIN).toZonedDateTimeISO(tz);
  if (input.closedDates.includes(start.toPlainDate().toString())) return false;
  const row = hoursByWeekday(input.hours).get(weekdayOf(start.toPlainDate()));
  if (!row) return false;
  if (!start.toPlainDate().equals(end.toPlainDate())) return false;
  return Temporal.PlainTime.compare(start.toPlainTime(), row.opens) >= 0 && Temporal.PlainTime.compare(end.toPlainTime(), row.closes) <= 0;
}
