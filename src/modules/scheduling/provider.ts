/**
 * The outside calendar, as the booking engine sees it. Pure types: no network, no SDK.
 * The Google adapter (src/integrations/google/calendar.ts) and the test fake both implement it.
 *
 * Every call answers with a ProviderOutcome. The kinds are kept apart on purpose:
 *  - `timeout` is NOT a failure and NOT a success. The write may or may not have landed; the caller must look
 *    the event up by its id before any retry.
 *  - `duplicate` means an event with this id already exists (a retry of our own create, normally).
 *  - `auth_revoked` means the person withdrew access (or the refresh token died); stop trying, tell the owner.
 */

export type ProviderOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "duplicate" }
  | { kind: "not_found" }
  | { kind: "auth_revoked" }
  | { kind: "rate_limited" }
  | { kind: "timeout" }
  | { kind: "failed"; status?: number; reason?: string };

export type ProviderKind = ProviderOutcome<never>["kind"];

export interface EventInput {
  /** Our appointment uuid without hyphens: base32hex-safe, so the provider can enforce one event per visit. */
  id: string;
  summary: string;
  location?: string | null;
  /** UTC instants, ISO 8601. */
  startsAt: string;
  endsAt: string;
  /** IANA zone the event is shown in. */
  timeZone: string;
}

export interface EventSnapshot {
  eventId: string;
  /** UTC ISO instants; null for an all-day event, which we never create. */
  startsAt: string | null;
  endsAt: string | null;
}

export interface BusyInterval {
  start: string;
  end: string;
}

export interface CalendarProvider {
  freeBusy(
    calendarId: string,
    range: { from: string; to: string },
    timeZone: string,
  ): Promise<ProviderOutcome<{ busy: BusyInterval[] }>>;
  createEvent(calendarId: string, event: EventInput): Promise<ProviderOutcome<EventSnapshot>>;
  getEvent(calendarId: string, eventId: string): Promise<ProviderOutcome<EventSnapshot>>;
  /** Changes only the times. Never sends attendees or any array field. */
  patchEvent(
    calendarId: string,
    eventId: string,
    change: { startsAt: string; endsAt: string; timeZone: string },
  ): Promise<ProviderOutcome<EventSnapshot>>;
  /** An event that is already gone counts as ok. */
  deleteEvent(calendarId: string, eventId: string): Promise<ProviderOutcome<null>>;
}

/** A person's connected calendar: the provider (bound to their tokens) and the calendar it writes to. */
export interface CalendarHandle {
  connectionId: string;
  calendarId: string;
  provider: CalendarProvider;
}

/** Finds a person's calendar, or null when they have none that can be used (not connected, or not configured). */
export type CalendarResolver = (tenantId: string, staffId: string) => Promise<CalendarHandle | null>;

/** True when both are valid timestamps for the same instant (offsets are honoured). */
export function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}
