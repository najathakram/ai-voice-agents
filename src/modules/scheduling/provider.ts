/**
 * The outside calendar, as the booking engine sees it. Pure types: no network, no SDK.
 * The Google adapter (src/integrations/google/calendar.ts) and the test fake both implement it.
 *
 * Every call answers with a ProviderOutcome. The kinds are kept apart on purpose:
 *  - `unknown` is NOT a failure and NOT a success. A write may or may not have landed (timeout, dropped connection,
 *    ANY 5xx, an answer we cannot read, a 4xx the contracts document does not record). The caller must look the
 *    event up by its id before anything else. `timedOut` marks a call that ran out of time (the call budget, the
 *    adapter's own timeout or a dropped connection): the request may STILL be in flight at the provider, so a lookup
 *    right after it proves nothing about "not there". Such an outcome is `unresolved` for two minutes (J1).
 *    `denied` marks a 403 that is neither a rate reason nor a documented refusal: still unknown for the write, but it is a
 *    failed attempt toward "dead" like a 401 (nothing about the event is learned, the connection may have lost access).
 *  - `unavailable` means nothing was sent: the connection's tokens could not be read or refreshed. Nothing was
 *    written, nothing is known, and it is not a refusal.
 *  - `failed` is only a 4xx that docs/contracts/provider-contracts.md records as a refusal.
 *  - `duplicate` means an event with this id already exists (a retry of our own create, normally).
 *  - `not_found` is definite only where the contracts document says so (a cancelled event, 404 notFound). `cancelled` marks
 *    the first (the id is held by a cancelled event: a new event cannot use it), plain the second.
 *  - `auth_revoked` means the provider refused our credentials after a refresh; the write was not applied.
 */

export type ProviderOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "duplicate" }
  /** `cancelled`: the event exists as a cancelled stub (a delete that Google still remembers); plain: 404. */
  | { kind: "not_found"; cancelled?: true }
  | { kind: "auth_revoked" }
  | { kind: "rate_limited" }
  | { kind: "unavailable" }
  | { kind: "unknown"; timedOut?: true; denied?: true }
  | { kind: "failed"; status?: number; reason?: string };

export type ProviderKind = ProviderOutcome<never>["kind"];

/**
 * What we stamp on every event we write (Google `extendedProperties.private`, provider-contracts.md section 15):
 * `rcpt_tenant` is the tenant that owns the event, `rcpt_v` the visit's `sync_version` the write was made for.
 */
export interface EventStamp {
  tenant: string;
  version: number;
}

export interface EventInput {
  /** Our appointment uuid without hyphens plus two hex digits of its generation: base32hex-safe, used once. */
  id: string;
  summary: string;
  location?: string | null;
  /** UTC instants, ISO 8601. */
  startsAt: string;
  endsAt: string;
  /** IANA zone the event is shown in. */
  timeZone: string;
  stamp?: EventStamp;
}

/** One event of a listing, as far as the planner needs it. A cancelled event carries only its id (contracts section 15). */
export interface ListedEvent {
  id: string;
  cancelled: boolean;
  startsAt: string | null;
  endsAt: string | null;
  /** The private properties we stamped (strings only). */
  tenant: string | null;
  version: number | null;
}

export interface ListQuery {
  timeMin: string;
  timeMax: string;
  /** ONE private property constraint, `name=value` (repeated constraints are OR-ed by Google, so we never send two). */
  privateProperty: string;
  pageToken?: string | null;
  maxResults?: number;
}

export interface ListPage {
  events: ListedEvent[];
  nextPageToken: string | null;
}

export interface EventSnapshot {
  eventId: string;
  /** UTC ISO instants; null for an all-day event, which we never create. */
  startsAt: string | null;
  endsAt: string | null;
  /** Our stamp as the event carries it (null when the event has none, or an unreadable one). */
  tenant?: string | null;
  version?: number | null;
}

export interface BusyInterval {
  start: string;
  end: string;
}

/**
 * Every call takes an optional abort `signal` as its last argument. Once it has fired, the adapter must not send
 * anything more: not after a token refresh, not on a retry after a 401, not on a retry after a rate limit (J1).
 */
export interface CalendarProvider {
  freeBusy(
    calendarId: string,
    range: { from: string; to: string },
    timeZone: string,
    signal?: AbortSignal,
  ): Promise<ProviderOutcome<{ busy: BusyInterval[] }>>;
  createEvent(calendarId: string, event: EventInput, signal?: AbortSignal): Promise<ProviderOutcome<EventSnapshot>>;
  /** A cancelled (deleted) event answers `not_found`. */
  getEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<ProviderOutcome<EventSnapshot>>;
  /** Changes only the times and our stamp. Never sends attendees or any array field. */
  patchEvent(
    calendarId: string,
    eventId: string,
    change: { startsAt: string; endsAt: string; timeZone: string; stamp?: EventStamp },
    signal?: AbortSignal,
  ): Promise<ProviderOutcome<EventSnapshot>>;
  /** One page of the events carrying our tenant stamp (no `syncToken`, no `showDeleted`). */
  listEvents(calendarId: string, query: ListQuery, signal?: AbortSignal): Promise<ProviderOutcome<ListPage>>;
  /** An event that is already gone counts as ok (410) or `not_found` (404). */
  deleteEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<ProviderOutcome<null>>;
}

/** A person's connected calendar: the provider (bound to their tokens) and the calendar it writes to. */
export interface CalendarHandle {
  connectionId: string;
  calendarId: string;
  provider: CalendarProvider;
}

/**
 * What looking up a calendar can answer. `none` and `unavailable` are different on purpose:
 *  - `none`: the person has no connection row. Our calendar is the record.
 *  - `ready`: a handle that can be used right now.
 *  - `unavailable`: a connection row exists but no handle can be built (missing key or environment, unreadable or
 *    undecryptable tokens, a read error, the connection in `error`). NOT the same as `none`: nothing may be
 *    confirmed, and nothing may be refused either. Carries the connection when it is known.
 */
export type CalendarLookup =
  | { kind: "none" }
  | { kind: "ready"; handle: CalendarHandle }
  | { kind: "unavailable"; connectionId: string | null };

export interface CalendarResolver {
  /** The person's live connection (any status but withdrawn). */
  forStaff(tenantId: string, staffId: string): Promise<CalendarLookup>;
  /** One specific connection by id (the one that holds a visit's event). */
  forConnection(tenantId: string, connectionId: string): Promise<CalendarLookup>;
}

/** True when both are valid timestamps for the same instant (offsets are honoured). */
export function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

/**
 * Gives every call of a provider a time budget. A call that takes longer answers `unknown` with `timedOut` (the
 * write may still land, which is exactly what `unknown` means) AND its abort signal fires, so an adapter that has not
 * sent yet (slow token refresh, a retry waiting) never sends later: a timed-out call cannot create an event after the
 * engine has moved on (J1). One slow provider cannot hold a job run or a request.
 */
export function withCallBudget(provider: CalendarProvider, ms: number): CalendarProvider {
  const budget = <T>(call: (signal: AbortSignal) => Promise<ProviderOutcome<T>>): Promise<ProviderOutcome<T>> =>
    new Promise((resolve) => {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
        resolve({ kind: "unknown", timedOut: true });
      }, ms);
      call(controller.signal).then(
        (out) => {
          clearTimeout(timer);
          resolve(out);
        },
        () => {
          clearTimeout(timer);
          resolve({ kind: "unknown", timedOut: true });
        },
      );
    });
  return {
    freeBusy: (c, r, z) => budget((signal) => provider.freeBusy(c, r, z, signal)),
    createEvent: (c, e) => budget((signal) => provider.createEvent(c, e, signal)),
    getEvent: (c, e) => budget((signal) => provider.getEvent(c, e, signal)),
    patchEvent: (c, e, ch) => budget((signal) => provider.patchEvent(c, e, ch, signal)),
    deleteEvent: (c, e) => budget((signal) => provider.deleteEvent(c, e, signal)),
    listEvents: (c, q) => budget((signal) => provider.listEvents(c, q, signal)),
  };
}
