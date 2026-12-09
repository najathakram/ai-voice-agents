import type {
  BusyInterval,
  CalendarHandle,
  CalendarProvider,
  CalendarResolver,
  EventInput,
  EventSnapshot,
  ProviderOutcome,
} from "@/modules/scheduling/provider";

/**
 * An in-memory calendar that behaves like the provider where it matters to the booking engine, plus switches
 * to make it misbehave on purpose. Nothing here touches the network.
 *
 * Failure modes are queued per operation and consumed in order, so a test can say "the first create times out
 * AFTER the event was stored, the second one works".
 */

export type Operation = "freeBusy" | "create" | "get" | "patch" | "delete";

export type Fault =
  /** The call returns `timeout` but the write HAS been applied (the dangerous case). */
  | "timeout_after_apply"
  /** The call returns `timeout` and the write was NOT applied. */
  | "timeout_before_apply"
  | "auth_revoked"
  | "rate_limited"
  | "failed"
  /** Plain failure with a Google-style reason. */
  | "forbidden";

interface StoredEvent {
  id: string;
  startsAt: string;
  endsAt: string;
  summary: string;
  location: string | null;
}

export class FakeCalendar implements CalendarProvider {
  /** calendarId -> eventId -> event */
  readonly calendars = new Map<string, Map<string, StoredEvent>>();
  /** Every call, in order, for assertions: [operation, calendarId, eventId?] */
  readonly calls: Array<[Operation, string, string?]> = [];
  /** Busy intervals returned by freeBusy, per calendar (outside events that are not ours). */
  readonly busy = new Map<string, BusyInterval[]>();
  private readonly faults: Record<Operation, Fault[]> = { freeBusy: [], create: [], get: [], patch: [], delete: [] };

  failNext(op: Operation, ...faults: Fault[]): this {
    this.faults[op].push(...faults);
    return this;
  }

  /** Makes every future call of this kind fail the same way until `clearFaults`. */
  failAlways(op: Operation, fault: Fault): this {
    this.faults[op] = Array.from({ length: 1000 }, () => fault);
    return this;
  }

  clearFaults(): this {
    for (const k of Object.keys(this.faults) as Operation[]) this.faults[k] = [];
    return this;
  }

  events(calendarId: string): StoredEvent[] {
    return [...(this.calendars.get(calendarId)?.values() ?? [])];
  }

  event(calendarId: string, eventId: string): StoredEvent | undefined {
    return this.calendars.get(calendarId)?.get(eventId);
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

  private static faultOutcome(f: Fault): ProviderOutcome<never> | null {
    switch (f) {
      case "auth_revoked":
        return { kind: "auth_revoked" };
      case "rate_limited":
        return { kind: "rate_limited" };
      case "failed":
        return { kind: "failed", status: 500 };
      case "forbidden":
        return { kind: "failed", status: 403, reason: "forbidden" };
      case "timeout_before_apply":
        return { kind: "timeout" };
      case "timeout_after_apply":
        return null;
    }
  }

  private snapshot(e: StoredEvent): EventSnapshot {
    return { eventId: e.id, startsAt: e.startsAt, endsAt: e.endsAt };
  }

  async freeBusy(calendarId: string): Promise<ProviderOutcome<{ busy: BusyInterval[] }>> {
    this.calls.push(["freeBusy", calendarId]);
    const f = this.nextFault("freeBusy");
    if (f) {
      const o = FakeCalendar.faultOutcome(f);
      return o ?? { kind: "timeout" };
    }
    const own = this.events(calendarId).map((e) => ({ start: e.startsAt, end: e.endsAt }));
    return { kind: "ok", value: { busy: [...(this.busy.get(calendarId) ?? []), ...own] } };
  }

  async createEvent(calendarId: string, event: EventInput): Promise<ProviderOutcome<EventSnapshot>> {
    this.calls.push(["create", calendarId, event.id]);
    const f = this.nextFault("create");
    const store = this.store(calendarId);
    const apply = (): ProviderOutcome<EventSnapshot> => {
      if (store.has(event.id)) return { kind: "duplicate" };
      const e: StoredEvent = { id: event.id, startsAt: event.startsAt, endsAt: event.endsAt, summary: event.summary, location: event.location ?? null };
      store.set(event.id, e);
      return { kind: "ok", value: this.snapshot(e) };
    };
    if (f) {
      if (f === "timeout_after_apply") {
        apply();
        return { kind: "timeout" };
      }
      return FakeCalendar.faultOutcome(f)!;
    }
    return apply();
  }

  async getEvent(calendarId: string, eventId: string): Promise<ProviderOutcome<EventSnapshot>> {
    this.calls.push(["get", calendarId, eventId]);
    const f = this.nextFault("get");
    if (f) return FakeCalendar.faultOutcome(f) ?? { kind: "timeout" };
    const e = this.event(calendarId, eventId);
    return e ? { kind: "ok", value: this.snapshot(e) } : { kind: "not_found" };
  }

  async patchEvent(
    calendarId: string,
    eventId: string,
    change: { startsAt: string; endsAt: string; timeZone: string },
  ): Promise<ProviderOutcome<EventSnapshot>> {
    this.calls.push(["patch", calendarId, eventId]);
    const f = this.nextFault("patch");
    const apply = (): ProviderOutcome<EventSnapshot> => {
      const e = this.event(calendarId, eventId);
      if (!e) return { kind: "not_found" };
      e.startsAt = change.startsAt;
      e.endsAt = change.endsAt;
      return { kind: "ok", value: this.snapshot(e) };
    };
    if (f) {
      if (f === "timeout_after_apply") {
        apply();
        return { kind: "timeout" };
      }
      return FakeCalendar.faultOutcome(f)!;
    }
    return apply();
  }

  async deleteEvent(calendarId: string, eventId: string): Promise<ProviderOutcome<null>> {
    this.calls.push(["delete", calendarId, eventId]);
    const f = this.nextFault("delete");
    const apply = (): ProviderOutcome<null> => {
      // Like Google: an event that is already gone is "gone", not an error the caller must handle.
      this.calendars.get(calendarId)?.delete(eventId);
      return { kind: "ok", value: null };
    };
    if (f) {
      if (f === "timeout_after_apply") {
        apply();
        return { kind: "timeout" };
      }
      return FakeCalendar.faultOutcome(f)!;
    }
    return apply();
  }
}

/**
 * A resolver over fakes: `connect(staffId, calendarId)` makes that person's calendar usable. Staff with no entry
 * resolve to null (no calendar). The same FakeCalendar instance backs every person, keyed by calendar id.
 */
export function fakeResolver(fake: FakeCalendar, map: Map<string, string> = new Map()): { resolve: CalendarResolver; connect: (staffId: string, calendarId: string) => void; disconnect: (staffId: string) => void } {
  return {
    resolve: async (_tenantId, staffId): Promise<CalendarHandle | null> => {
      const calendarId = map.get(staffId);
      return calendarId ? { connectionId: `fake-${staffId}`, calendarId, provider: fake } : null;
    },
    connect: (staffId, calendarId) => void map.set(staffId, calendarId),
    disconnect: (staffId) => void map.delete(staffId),
  };
}
