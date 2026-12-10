import type {
  BusyInterval,
  CalendarHandle,
  CalendarLookup,
  CalendarProvider,
  CalendarResolver,
  EventInput,
  EventSnapshot,
  ProviderOutcome,
} from "@/modules/scheduling/provider";
import { withCallBudget } from "@/modules/scheduling/provider";

/**
 * An in-memory calendar that behaves like the provider where it matters to the booking engine, plus switches
 * to make it misbehave on purpose. Nothing here touches the network.
 *
 * Failure modes are queued per operation and consumed in order, so a test can say "the first create answers
 * `unknown` AFTER the event was stored, the second one works".
 */

export type Operation = "freeBusy" | "create" | "get" | "patch" | "delete";

export type Fault =
  /** The call answers `unknown` but the write HAS been applied (the dangerous case: timeout, any 5xx). */
  | "unknown_after_apply"
  /** The call answers `unknown` and the write was NOT applied. */
  | "unknown_before_apply"
  | "auth_revoked"
  | "rate_limited"
  /** A documented refusal (4xx): nothing was written. */
  | "failed"
  | "forbidden"
  /** No request could be sent (tokens unusable). */
  | "unavailable"
  /** A 403 that is neither a rate reason nor a documented refusal: unknown for the write, nothing applied. */
  | "denied";

interface StoredEvent {
  id: string;
  startsAt: string;
  endsAt: string;
  summary: string;
  location: string | null;
}

export class FakeCalendar implements CalendarProvider {
  /** scopedCalendarId -> eventId -> event */
  readonly calendars = new Map<string, Map<string, StoredEvent>>();
  /** Every call, in order, for assertions: [operation, calendarId, eventId?] */
  readonly calls: Array<[Operation, string, string?]> = [];
  /** Busy intervals returned by freeBusy, per calendar (outside events that are not ours). */
  readonly busy = new Map<string, BusyInterval[]>();
  /** Event ids that were created at least once, per calendar: an id must never be created twice. */
  readonly everCreated: Array<[string, string]> = [];
  private readonly faults: Record<Operation, Fault[]> = { freeBusy: [], create: [], get: [], patch: [], delete: [] };
  private readonly delays: Record<Operation, number[]> = { freeBusy: [], create: [], get: [], patch: [], delete: [] };
  private readonly lates: Record<Operation, number[]> = { freeBusy: [], create: [], get: [], patch: [], delete: [] };

  failNext(op: Operation, ...faults: Fault[]): this {
    this.faults[op].push(...faults);
    return this;
  }

  /** Makes every future call of this kind fail the same way until `clearFaults`. */
  failAlways(op: Operation, fault: Fault): this {
    this.faults[op] = Array.from({ length: 1000 }, () => fault);
    return this;
  }

  /** The next call of this kind waits this long before it does anything (a slow provider). */
  slowNext(op: Operation, ...ms: number[]): this {
    this.delays[op].push(...ms);
    return this;
  }

  /**
   * The next call of this kind is SENT at once and the provider takes this long to carry it out: the write lands
   * (and answers) after the delay, even if the caller gave up and aborted meanwhile. Unlike `slowNext` (the caller
   * is slow BEFORE it sends, e.g. a token refresh, so an abort stops the send), this write is already out of reach.
   */
  landLateNext(op: Operation, ...ms: number[]): this {
    this.lates[op].push(...ms);
    return this;
  }

  clearFaults(): this {
    for (const k of Object.keys(this.faults) as Operation[]) {
      this.faults[k] = [];
      this.delays[k] = [];
      this.lates[k] = [];
    }
    return this;
  }

  events(calendarId: string): StoredEvent[] {
    return [...(this.calendars.get(calendarId)?.values() ?? [])];
  }

  event(calendarId: string, eventId: string): StoredEvent | undefined {
    return this.calendars.get(calendarId)?.get(eventId);
  }

  /** Every event of every calendar whose id starts with this prefix (a visit's uuid without hyphens). */
  eventsWithPrefix(prefix: string): Array<{ calendarId: string; event: StoredEvent }> {
    const out: Array<{ calendarId: string; event: StoredEvent }> = [];
    for (const [calendarId, store] of this.calendars) for (const event of store.values()) if (event.id.startsWith(prefix)) out.push({ calendarId, event });
    return out;
  }

  /** Puts an event there as if somebody else (or an earlier try of ours) created it. */
  seed(calendarId: string, e: StoredEvent): void {
    this.store(calendarId).set(e.id, e);
  }

  count(op: Operation): number {
    return this.calls.filter(([o]) => o === op).length;
  }

  private store(calendarId: string): Map<string, StoredEvent> {
    let m = this.calendars.get(calendarId);
    if (!m) {
      m = new Map();
      this.calendars.set(calendarId, m);
    }
    return m;
  }

  private nextFault(op: Operation): Fault | undefined {
    return this.faults[op].shift();
  }

  /** Waits out a slow caller. True when the caller's signal fired meanwhile: the adapter then refuses to send. */
  private async pause(op: Operation, signal?: AbortSignal): Promise<boolean> {
    const ms = this.delays[op].shift();
    if (ms) await new Promise((r) => setTimeout(r, ms));
    return signal?.aborted === true;
  }

  /** A write the provider carries out late (already sent). Returns true when the call took the late path. */
  private async late(op: Operation): Promise<boolean> {
    const ms = this.lates[op].shift();
    if (!ms) return false;
    await new Promise((r) => setTimeout(r, ms));
    return true;
  }

  private static faultOutcome(f: Fault): ProviderOutcome<never> | null {
    switch (f) {
      case "auth_revoked":
        return { kind: "auth_revoked" };
      case "rate_limited":
        return { kind: "rate_limited" };
      case "failed":
        return { kind: "failed", status: 400, reason: "timeRangeEmpty" };
      case "forbidden":
        return { kind: "failed", status: 403, reason: "forbiddenForNonOrganizer" };
      case "unavailable":
        return { kind: "unavailable" };
      case "denied":
        return { kind: "unknown", denied: true };
      case "unknown_before_apply":
        return { kind: "unknown" };
      case "unknown_after_apply":
        return null;
    }
  }

  private snapshot(e: StoredEvent): EventSnapshot {
    return { eventId: e.id, startsAt: e.startsAt, endsAt: e.endsAt };
  }

  /** `scope` keeps people with the same calendar id string apart (H5): each connection has its own store. */
  async freeBusy(calendarId: string, _range?: unknown, _tz?: unknown, signal?: AbortSignal): Promise<ProviderOutcome<{ busy: BusyInterval[] }>> {
    this.calls.push(["freeBusy", calendarId]);
    if (await this.pause("freeBusy", signal)) return { kind: "unknown", timedOut: true };
    const f = this.nextFault("freeBusy");
    if (f) return FakeCalendar.faultOutcome(f) ?? { kind: "unknown" };
    const own = this.events(calendarId).map((e) => ({ start: e.startsAt, end: e.endsAt }));
    return { kind: "ok", value: { busy: [...(this.busy.get(calendarId) ?? []), ...own] } };
  }

  async createEvent(calendarId: string, event: EventInput, signal?: AbortSignal): Promise<ProviderOutcome<EventSnapshot>> {
    this.calls.push(["create", calendarId, event.id]);
    if (await this.pause("create", signal)) return { kind: "unknown", timedOut: true };
    await this.late("create");
    const f = this.nextFault("create");
    const store = this.store(calendarId);
    const apply = (): ProviderOutcome<EventSnapshot> => {
      if (store.has(event.id)) return { kind: "duplicate" };
      const e: StoredEvent = { id: event.id, startsAt: event.startsAt, endsAt: event.endsAt, summary: event.summary, location: event.location ?? null };
      store.set(event.id, e);
      this.everCreated.push([calendarId, event.id]);
      return { kind: "ok", value: this.snapshot(e) };
    };
    if (f) {
      if (f === "unknown_after_apply") {
        apply();
        return { kind: "unknown" };
      }
      return FakeCalendar.faultOutcome(f)!;
    }
    return apply();
  }

  async getEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<ProviderOutcome<EventSnapshot>> {
    this.calls.push(["get", calendarId, eventId]);
    if (await this.pause("get", signal)) return { kind: "unknown", timedOut: true };
    await this.late("get");
    const f = this.nextFault("get");
    if (f) return FakeCalendar.faultOutcome(f) ?? { kind: "unknown" };
    const e = this.event(calendarId, eventId);
    return e ? { kind: "ok", value: this.snapshot(e) } : { kind: "not_found" };
  }

  async patchEvent(
    calendarId: string,
    eventId: string,
    change: { startsAt: string; endsAt: string; timeZone: string },
    signal?: AbortSignal,
  ): Promise<ProviderOutcome<EventSnapshot>> {
    this.calls.push(["patch", calendarId, eventId]);
    if (await this.pause("patch", signal)) return { kind: "unknown", timedOut: true };
    await this.late("patch");
    const f = this.nextFault("patch");
    const apply = (): ProviderOutcome<EventSnapshot> => {
      const e = this.event(calendarId, eventId);
      if (!e) return { kind: "not_found" };
      e.startsAt = change.startsAt;
      e.endsAt = change.endsAt;
      return { kind: "ok", value: this.snapshot(e) };
    };
    if (f) {
      if (f === "unknown_after_apply") {
        apply();
        return { kind: "unknown" };
      }
      return FakeCalendar.faultOutcome(f)!;
    }
    return apply();
  }

  async deleteEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<ProviderOutcome<null>> {
    this.calls.push(["delete", calendarId, eventId]);
    if (await this.pause("delete", signal)) return { kind: "unknown", timedOut: true };
    await this.late("delete");
    const f = this.nextFault("delete");
    const apply = (): ProviderOutcome<null> => {
      // Like Google: an event that is already gone is "gone", not an error the caller must handle.
      this.calendars.get(calendarId)?.delete(eventId);
      return { kind: "ok", value: null };
    };
    if (f) {
      if (f === "unknown_after_apply") {
        apply();
        return { kind: "unknown" };
      }
      return FakeCalendar.faultOutcome(f)!;
    }
    return apply();
  }
}

/** A view of the fake that prefixes calendar ids, so two connections can both be called `primary` (H5). */
class ScopedCalendar implements CalendarProvider {
  constructor(
    private readonly fake: FakeCalendar,
    private readonly scope: string,
  ) {}
  private k(calendarId: string) {
    return this.scope ? `${this.scope}/${calendarId}` : calendarId;
  }
  freeBusy(calendarId: string, range: { from: string; to: string }, timeZone: string, signal?: AbortSignal) {
    return this.fake.freeBusy(this.k(calendarId), range, timeZone, signal);
  }
  createEvent(calendarId: string, event: EventInput, signal?: AbortSignal) {
    return this.fake.createEvent(this.k(calendarId), event, signal);
  }
  getEvent(calendarId: string, eventId: string, signal?: AbortSignal) {
    return this.fake.getEvent(this.k(calendarId), eventId, signal);
  }
  patchEvent(calendarId: string, eventId: string, change: { startsAt: string; endsAt: string; timeZone: string }, signal?: AbortSignal) {
    return this.fake.patchEvent(this.k(calendarId), eventId, change, signal);
  }
  deleteEvent(calendarId: string, eventId: string, signal?: AbortSignal) {
    return this.fake.deleteEvent(this.k(calendarId), eventId, signal);
  }
}

/** The same health reporting as the real resolver: failed attempts count toward "dead", a real answer clears. */
function reporting(
  inner: CalendarProvider,
  connectionId: string,
  note: (connectionId: string, available: boolean) => Promise<void>,
  hurt: Set<string>,
): CalendarProvider {
  const watch = async <T>(call: () => Promise<ProviderOutcome<T>>): Promise<ProviderOutcome<T>> => {
    const out = await call();
    if (out.kind === "auth_revoked" || out.kind === "unavailable" || (out.kind === "unknown" && out.denied === true)) {
      hurt.add(connectionId);
      await note(connectionId, false);
    } else if (out.kind !== "unknown" && hurt.delete(connectionId)) await note(connectionId, true);
    return out;
  };
  return {
    freeBusy: (c, r, z, signal) => watch(() => inner.freeBusy(c, r, z, signal)),
    createEvent: (c, e, signal) => watch(() => inner.createEvent(c, e, signal)),
    getEvent: (c, e, signal) => watch(() => inner.getEvent(c, e, signal)),
    patchEvent: (c, e, ch, signal) => watch(() => inner.patchEvent(c, e, ch, signal)),
    deleteEvent: (c, e, signal) => watch(() => inner.deleteEvent(c, e, signal)),
  };
}

export interface FakeResolver {
  resolver: CalendarResolver;
  /** Makes this connection usable for this person. `calendarId` may be the same string for everyone. */
  connect: (staffId: string, connectionId: string, calendarId: string) => void;
  /** The person's connection row is still in the database but no handle can be built (H3). */
  setUnavailable: (connectionId: string, unavailable: boolean) => void;
  /** Forget the person entirely: `none`. */
  forget: (staffId: string) => void;
  /** Where a connection's events live in the fake, for assertions. */
  scopedCalendarId: (connectionId: string, calendarId: string) => string;
}

/**
 * A resolver over the fake. `sameCalendarIdForAll` scopes every connection's events apart, so two people whose
 * calendar id is the same string never see each other's events (and the engine must compare connection ids).
 */
export function fakeResolver(
  fake: FakeCalendar,
  options: {
    scoped?: boolean;
    budgetMs?: number;
    /** Records the health of a connection like the real resolver does (a failed attempt, or a clear). Optional. */
    note?: (connectionId: string, available: boolean) => Promise<void>;
  } = {},
): FakeResolver {
  const byStaff = new Map<string, { connectionId: string; calendarId: string }>();
  const byConn = new Map<string, { connectionId: string; calendarId: string }>();
  const unavailable = new Set<string>();
  const hurt = new Set<string>();
  const scopeOf = (connectionId: string) => (options.scoped ? connectionId : "");
  const handle = async (c: { connectionId: string; calendarId: string }): Promise<CalendarLookup> => {
    if (unavailable.has(c.connectionId)) {
      hurt.add(c.connectionId);
      await options.note?.(c.connectionId, false);
      return { kind: "unavailable", connectionId: c.connectionId };
    }
    const inner = new ScopedCalendar(fake, scopeOf(c.connectionId));
    // The real call budget (and its abort signal) can sit in front of the fake, as it does in production.
    const budgeted = options.budgetMs ? withCallBudget(inner, options.budgetMs) : inner;
    const provider = options.note ? reporting(budgeted, c.connectionId, options.note, hurt) : budgeted;
    const h: CalendarHandle = { connectionId: c.connectionId, calendarId: c.calendarId, provider };
    return { kind: "ready", handle: h };
  };
  return {
    resolver: {
      forStaff: async (_t, staffId) => {
        const c = byStaff.get(staffId);
        return c ? handle(c) : { kind: "none" };
      },
      forConnection: async (_t, connectionId) => {
        const c = byConn.get(connectionId);
        return c ? handle(c) : { kind: "unavailable", connectionId };
      },
    },
    connect: (staffId, connectionId, calendarId) => {
      const c = { connectionId, calendarId };
      // A reconnect replaces the person's earlier connection: that one can no longer be used by anybody.
      const earlier = byStaff.get(staffId);
      if (earlier && earlier.connectionId !== connectionId) byConn.delete(earlier.connectionId);
      byStaff.set(staffId, c);
      byConn.set(connectionId, c);
    },
    setUnavailable: (connectionId, v) => void (v ? unavailable.add(connectionId) : unavailable.delete(connectionId)),
    forget: (staffId) => void byStaff.delete(staffId),
    scopedCalendarId: (connectionId, calendarId) => (scopeOf(connectionId) ? `${scopeOf(connectionId)}/${calendarId}` : calendarId),
  };
}
