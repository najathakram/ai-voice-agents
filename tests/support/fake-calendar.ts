import type {
  BusyInterval,
  CalendarHandle,
  CalendarLookup,
  CalendarProvider,
  CalendarResolver,
  EventInput,
  EventSnapshot,
  EventStamp,
  ListedEvent,
  ListPage,
  ListQuery,
  ProviderOutcome,
} from "@/modules/scheduling/provider";
import { withCallBudget } from "@/modules/scheduling/provider";

/**
 * An in-memory calendar that behaves like the provider where it matters to the booking engine, plus switches
 * to make it misbehave on purpose. Nothing here touches the network.
 *
 * Failure modes are queued per operation and consumed in order, so a test can say "the first create answers
 * `unknown` AFTER the event was stored, the second one works".
 *
 * Stated assumptions about Google (S2-spec.md, section "Assumptions"). Real Google cannot be tested, so this fake
 * follows them and nothing else; the spec's safety rules are only as strong as these three lines:
 *   A1  a request we sent lands no later than SETTLE (120 s) after it was sent, or never. Late writes are held in
 *       `pending` and applied only by `landDue` / `landAll`, so a model test decides WHEN inside the window.
 *       This includes a 5xx delete that lands after a 200 lookup.
 *   A2  Google never reuses an event id: an id that was ever created answers 409 duplicate (switch `strictIds`).
 *   A3  a write that answered 2xx or a documented 4xx is visible to a later get (the store is updated at once).
 *   P1  a patch on a deleted event does not bring it back (calendar.ts:21: a patch cannot create). Like the real
 *       adapter it answers `unknown` for an event a person deleted (Google returns a cancelled body; use `remove`, not
 *       `calendars.get(..).delete(..)`, so the stub is remembered) and `not_found` for an id never used. A late patch
 *       that finds the event gone changes nothing.
 */

export type Operation = "freeBusy" | "create" | "get" | "patch" | "delete" | "list";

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
  | "denied"
  /** The request was sent, the call timed out, and the write lands LATER (held until `landDue` / `landAll`, A1). */
  | "late_timeout"
  /** The request was sent, the call answered a 5xx, and the write lands LATER (held until `landDue` / `landAll`, A1). */
  | "late_5xx"
  /** The call timed out and the write never lands (a request that was lost on the way). */
  | "timeout_never"
  /** The call's signal fired before anything was sent: nothing is written and no call is recorded. */
  | "abort_before_send"
  /** The token source failed (`unknown`, calendar.ts:109): nothing was sent and no call is recorded. */
  | "token_unknown";

export type WriteOperation = "create" | "patch" | "delete";

/** A write that was sent and will land later. `deadlineMs` is a real-time instant (Date.now() scale). */
export interface PendingWrite {
  op: WriteOperation;
  calendarId: string;
  eventId: string;
  /** The create's event (create only). */
  event?: { startsAt: string; endsAt: string; summary: string; location: string | null; stamp?: EventStamp };
  /** The patch's times and stamp (patch only). */
  change?: { startsAt: string; endsAt: string; stamp?: EventStamp };
  /** It lands at the latest at this instant (sent + SETTLE). */
  deadlineMs: number;
  /** Order of sending, on the fake's one counter (shared with `callSeq` and `landed`). */
  seq: number;
}

export interface StoredEvent {
  id: string;
  startsAt: string;
  endsAt: string;
  summary: string;
  location: string | null;
  /** Our private properties (`rcpt_tenant`, `rcpt_v`). Absent on an event made by a person or by an older version of us. */
  tenant?: string;
  version?: number;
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
  /** The order of every call and landing, on one counter: `callSeq[i]` belongs to `calls[i]`. */
  readonly callSeq: number[] = [];
  /** Writes sent and not landed yet (A1). Cleared by nothing but landing: `clearFaults` leaves them alone. */
  readonly pending: PendingWrite[] = [];
  /** Late writes that did land, in order. */
  readonly landed: Array<{ seq: number; op: WriteOperation; calendarId: string; eventId: string }> = [];
  /** Called just before a pending write is applied (a model test checks "no write after release" here). */
  onLand?: (w: PendingWrite) => void;
  /** Called at the start of every write call, after it is recorded and before any fault applies. */
  beforeWrite?: (op: WriteOperation, calendarId: string, eventId: string) => Promise<void>;
  /** Called at the start of every get, after it is recorded (a person edits the event just before the lookup). */
  beforeGet?: (calendarId: string, eventId: string) => void;
  /** A2: an id that was ever created answers `duplicate` for ever, even after a delete. Off by default (older tests). */
  strictIds = false;
  /** A1: how long after sending a held write may stay pending. */
  static readonly SETTLE_MS = 120_000;
  private seq = 0;
  /** Every list call's `privateProperty` filter, in order (a test asserts exactly one per call, P26 red F2). */
  readonly listFilters: string[] = [];
  /** Ids a listing leaves out although the event exists (list lag: Google lists are eventually consistent). */
  readonly listLag = new Set<string>();
  /** Page size cap per list call; a test sets 2 to force paging. Real Google: 250 default, 2500 max. */
  listPageSize = 250;
  /** True: a listing also carries cancelled events as id-only stubs (showDeleted), to show the planner ignores them. */
  listCancelledStubs = false;
  /** From this page number on (1 is the first) every list call answers `unknown` (a listing that cannot be finished). Null: never. */
  listFailFromPage: number | null = null;
  /** Ids that were deleted: a get answers `not_found` and a listing may show them as stubs. */
  readonly cancelledIds = new Set<string>();
  /** A second copy of an id (Google may not detect id collisions): shown twice in a listing, `get` sees the first. */
  readonly extraCopies = new Map<string, StoredEvent[]>();
  private readonly faults: Record<Operation, Fault[]> = { freeBusy: [], create: [], get: [], patch: [], delete: [], list: [] };
  private readonly delays: Record<Operation, number[]> = { freeBusy: [], create: [], get: [], patch: [], delete: [], list: [] };
  private readonly lates: Record<Operation, number[]> = { freeBusy: [], create: [], get: [], patch: [], delete: [], list: [] };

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

  private record(op: Operation, calendarId: string, eventId?: string): [Operation, string, string?] {
    this.landDue(); // A1: a write whose window has passed has landed before the next request is served
    const entry: [Operation, string, string?] = eventId === undefined ? [op, calendarId] : [op, calendarId, eventId];
    this.calls.push(entry);
    this.callSeq.push(++this.seq);
    return entry;
  }

  /** A fault that means nothing was sent: the call must not show in `calls`. */
  private static sentNothing(f: Fault | undefined): boolean {
    return f === "abort_before_send" || f === "token_unknown";
  }

  private unrecord(entry: [Operation, string, string?]): void {
    const at = this.calls.indexOf(entry);
    if (at < 0) return;
    this.calls.splice(at, 1);
    this.callSeq.splice(at, 1);
  }

  /** Keeps a sent write for later (A1) and answers like the fault says. */
  private hold(p: Omit<PendingWrite, "deadlineMs" | "seq">): void {
    this.pending.push({ ...p, deadlineMs: Date.now() + FakeCalendar.SETTLE_MS, seq: ++this.seq });
  }

  private applyWrite(w: PendingWrite): void {
    const store = this.store(w.calendarId);
    if (w.op === "create" && w.event) {
      // A create that finds its id used changes nothing (A2).
      if (store.has(w.eventId) || (this.strictIds && this.everCreated.some(([c, id]) => c === w.calendarId && id === w.eventId))) return;
      store.set(w.eventId, { id: w.eventId, startsAt: w.event.startsAt, endsAt: w.event.endsAt, summary: w.event.summary, location: w.event.location, ...FakeCalendar.stampFields(w.event.stamp) });
      this.everCreated.push([w.calendarId, w.eventId]);
    } else if (w.op === "patch" && w.change) {
      const e = store.get(w.eventId);
      // P1: a patch cannot create, and a late patch does not bring a deleted event back.
      if (e) {
        e.startsAt = w.change.startsAt;
        e.endsAt = w.change.endsAt;
        if (w.change.stamp) Object.assign(e, FakeCalendar.stampFields(w.change.stamp));
      }
    } else if (w.op === "delete") {
      if (store.delete(w.eventId)) this.cancelledIds.add(`${w.calendarId}\u0000${w.eventId}`);
    }
  }

  /** Lands the pending writes whose deadline has come (in sending order) and returns them. */
  landDue(nowMs: number = Date.now()): PendingWrite[] {
    return this.landWhere((w) => w.deadlineMs <= nowMs);
  }

  /** A write may land at any time inside its window (A1): lands the oldest pending one now. Returns it, or undefined. */
  landFirst(): PendingWrite | undefined {
    const first = [...this.pending].sort((a, b) => a.seq - b.seq)[0];
    if (!first) return undefined;
    return this.landWhere((w) => w === first)[0];
  }

  /** The next number on the counter shared by calls and landings (a model test arms "after the release" with it). */
  mark(): number {
    return ++this.seq;
  }

  /** A person deletes the event in Google (a model test's `personEdit`). */
  remove(calendarId: string, eventId: string): boolean {
    const had = this.calendars.get(calendarId)?.delete(eventId) ?? false;
    if (had) this.cancelledIds.add(`${calendarId}\u0000${eventId}`);
    return had;
  }

  /** A person drags the event to other times in Google: the times change, our stamp does not (they do not touch it). */
  drag(calendarId: string, eventId: string, startsAt: string, endsAt: string): boolean {
    const e = this.event(calendarId, eventId);
    if (!e) return false;
    e.startsAt = startsAt;
    e.endsAt = endsAt;
    return true;
  }

  private static stampFields(stamp: EventStamp | undefined): { tenant?: string; version?: number } {
    return stamp ? { tenant: stamp.tenant, version: stamp.version } : {};
  }

  /** Lands every pending write (the drain of a model run). */
  landAll(): PendingWrite[] {
    return this.landWhere(() => true);
  }

  private landWhere(pick: (w: PendingWrite) => boolean): PendingWrite[] {
    const due = this.pending.filter(pick).sort((a, b) => a.seq - b.seq);
    for (const w of due) {
      this.pending.splice(this.pending.indexOf(w), 1);
      this.landed.push({ seq: ++this.seq, op: w.op, calendarId: w.calendarId, eventId: w.eventId });
      this.onLand?.(w);
      this.applyWrite(w);
    }
    return due;
  }

  /**
   * Moves every stored event and every pending write back by `ms` (the database clock of a model run was moved the
   * same way): the times of events and of pending writes, and the deadlines of pending writes.
   */
  shift(ms: number): void {
    const back = (iso: string) => new Date(Date.parse(iso) - ms).toISOString();
    for (const store of this.calendars.values())
      for (const e of store.values()) {
        e.startsAt = back(e.startsAt);
        e.endsAt = back(e.endsAt);
      }
    for (const w of this.pending) {
      w.deadlineMs -= ms;
      if (w.event) w.event = { ...w.event, startsAt: back(w.event.startsAt), endsAt: back(w.event.endsAt) };
      if (w.change) w.change = { startsAt: back(w.change.startsAt), endsAt: back(w.change.endsAt) };
    }
  }

  /** Does the pending list hold a write of one of these kinds for this event? */
  hasPending(calendarId: string, eventId: string, ops: readonly WriteOperation[] = ["create", "patch", "delete"]): boolean {
    return this.pending.some((w) => w.calendarId === calendarId && w.eventId === eventId && ops.includes(w.op));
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
      case "late_5xx":
      case "token_unknown":
        return { kind: "unknown" };
      case "late_timeout":
      case "timeout_never":
      case "abort_before_send":
        return { kind: "unknown", timedOut: true };
      case "unknown_after_apply":
        return null;
    }
  }

  private snapshot(e: StoredEvent): EventSnapshot {
    return { eventId: e.id, startsAt: e.startsAt, endsAt: e.endsAt, ...(e.tenant !== undefined ? { tenant: e.tenant } : {}), ...(e.version !== undefined ? { version: e.version } : {}) };
  }

  /** `scope` keeps people with the same calendar id string apart (H5): each connection has its own store. */
  async freeBusy(calendarId: string, _range?: unknown, _tz?: unknown, signal?: AbortSignal): Promise<ProviderOutcome<{ busy: BusyInterval[] }>> {
    const entry = this.record("freeBusy", calendarId);
    if (await this.pause("freeBusy", signal)) return { kind: "unknown", timedOut: true };
    const f = this.nextFault("freeBusy");
    if (FakeCalendar.sentNothing(f)) this.unrecord(entry);
    if (f) return FakeCalendar.faultOutcome(f) ?? { kind: "unknown" };
    const own = this.events(calendarId).map((e) => ({ start: e.startsAt, end: e.endsAt }));
    return { kind: "ok", value: { busy: [...(this.busy.get(calendarId) ?? []), ...own] } };
  }

  async createEvent(calendarId: string, event: EventInput, signal?: AbortSignal): Promise<ProviderOutcome<EventSnapshot>> {
    const entry = this.record("create", calendarId, event.id);
    await this.beforeWrite?.("create", calendarId, event.id);
    if (await this.pause("create", signal)) return { kind: "unknown", timedOut: true };
    await this.late("create");
    const f = this.nextFault("create");
    if (FakeCalendar.sentNothing(f)) {
      this.unrecord(entry);
      return FakeCalendar.faultOutcome(f!)!;
    }
    if (f === "late_timeout" || f === "late_5xx")
      this.hold({ op: "create", calendarId, eventId: event.id, event: { startsAt: event.startsAt, endsAt: event.endsAt, summary: event.summary, location: event.location ?? null, stamp: event.stamp } });
    const store = this.store(calendarId);
    const apply = (): ProviderOutcome<EventSnapshot> => {
      if (store.has(event.id) || (this.strictIds && this.everCreated.some(([c, id]) => c === calendarId && id === event.id))) return { kind: "duplicate" };
      const e: StoredEvent = { id: event.id, startsAt: event.startsAt, endsAt: event.endsAt, summary: event.summary, location: event.location ?? null, ...FakeCalendar.stampFields(event.stamp) };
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
    const entry = this.record("get", calendarId, eventId);
    this.beforeGet?.(calendarId, eventId);
    if (await this.pause("get", signal)) return { kind: "unknown", timedOut: true };
    await this.late("get");
    const f = this.nextFault("get");
    if (FakeCalendar.sentNothing(f)) this.unrecord(entry);
    if (f) return FakeCalendar.faultOutcome(f) ?? { kind: "unknown" };
    const e = this.event(calendarId, eventId);
    if (e) return { kind: "ok", value: this.snapshot(e) };
    // A deleted event is still known to Google as a cancelled stub (the adapter says so); an id never used is a plain 404.
    return this.cancelledIds.has(`${calendarId}\u0000${eventId}`) ? { kind: "not_found", cancelled: true } : { kind: "not_found" };
  }

  async patchEvent(
    calendarId: string,
    eventId: string,
    change: { startsAt: string; endsAt: string; timeZone: string; stamp?: EventStamp },
    signal?: AbortSignal,
  ): Promise<ProviderOutcome<EventSnapshot>> {
    const entry = this.record("patch", calendarId, eventId);
    await this.beforeWrite?.("patch", calendarId, eventId);
    if (await this.pause("patch", signal)) return { kind: "unknown", timedOut: true };
    await this.late("patch");
    const f = this.nextFault("patch");
    if (FakeCalendar.sentNothing(f)) {
      this.unrecord(entry);
      return FakeCalendar.faultOutcome(f!)!;
    }
    if (f === "late_timeout" || f === "late_5xx") this.hold({ op: "patch", calendarId, eventId, change: { startsAt: change.startsAt, endsAt: change.endsAt, stamp: change.stamp } });
    const apply = (): ProviderOutcome<EventSnapshot> => {
      const e = this.event(calendarId, eventId);
      // P1: a patch cannot create an event, and never brings a deleted one back.
      // The real adapter answers `unknown` for a deleted event (Google returns a cancelled body), a plain 404 for an unused id.
      if (!e) return this.cancelledIds.has(`${calendarId}\u0000${eventId}`) ? { kind: "unknown" } : { kind: "not_found" };
      e.startsAt = change.startsAt;
      e.endsAt = change.endsAt;
      if (change.stamp) Object.assign(e, FakeCalendar.stampFields(change.stamp));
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

  /**
   * events.list as contracts section 15 records it: only events whose private properties match the ONE constraint
   * (`name=value`), at most `listPageSize` per page, an opaque page token, events in `listLag` left out, and an id
   * that has a second copy listed twice. A constraint other than `rcpt_tenant=...` matches nothing (we send one only).
   */
  async listEvents(calendarId: string, query: ListQuery, signal?: AbortSignal): Promise<ProviderOutcome<ListPage>> {
    const entry = this.record("list", calendarId);
    this.listFilters.push(query.privateProperty);
    if (await this.pause("list", signal)) return { kind: "unknown", timedOut: true };
    const f = this.nextFault("list");
    if (FakeCalendar.sentNothing(f)) this.unrecord(entry);
    if (f) return FakeCalendar.faultOutcome(f) ?? { kind: "unknown" };
    const pageNo = query.pageToken ? Number(query.pageToken.replace("page-", "")) / Math.max(1, Math.min(query.maxResults ?? 250, this.listPageSize)) + 1 : 1;
    if (this.listFailFromPage !== null && pageNo >= this.listFailFromPage) return { kind: "unknown" };
    const [name, ...rest] = query.privateProperty.split("=");
    const value = rest.join("=");
    const matches = (e: StoredEvent) => name === "rcpt_tenant" && e.tenant === value;
    const inRange = (e: StoredEvent) => Date.parse(e.endsAt) > Date.parse(query.timeMin) && Date.parse(e.startsAt) < Date.parse(query.timeMax);
    const all: ListedEvent[] = [];
    for (const e of this.events(calendarId)) {
      if (this.listLag.has(e.id) || !matches(e) || !inRange(e)) continue;
      all.push({ id: e.id, cancelled: false, startsAt: e.startsAt, endsAt: e.endsAt, tenant: e.tenant ?? null, version: e.version ?? null });
      for (const copy of this.extraCopies.get(`${calendarId}\u0000${e.id}`) ?? [])
        all.push({ id: copy.id, cancelled: false, startsAt: copy.startsAt, endsAt: copy.endsAt, tenant: copy.tenant ?? null, version: copy.version ?? null });
    }
    if (this.listCancelledStubs)
      for (const key of this.cancelledIds)
        if (key.startsWith(`${calendarId}\u0000`)) all.push({ id: key.split("\u0000")[1]!, cancelled: true, startsAt: null, endsAt: null, tenant: null, version: null });
    const size = Math.min(query.maxResults ?? 250, this.listPageSize);
    const from = query.pageToken ? Number(query.pageToken.replace("page-", "")) : 0;
    if (!Number.isInteger(from) || from < 0) return { kind: "failed", status: 400, reason: "invalid" };
    const events = all.slice(from, from + size);
    return { kind: "ok", value: { events, nextPageToken: from + size < all.length ? `page-${from + size}` : null } };
  }

  /** A second copy of an event id in one calendar (Google may not detect an id collision). */
  addCopy(calendarId: string, e: StoredEvent): void {
    const key = `${calendarId}\u0000${e.id}`;
    this.extraCopies.set(key, [...(this.extraCopies.get(key) ?? []), e]);
  }

  async deleteEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<ProviderOutcome<null>> {
    const entry = this.record("delete", calendarId, eventId);
    await this.beforeWrite?.("delete", calendarId, eventId);
    if (await this.pause("delete", signal)) return { kind: "unknown", timedOut: true };
    await this.late("delete");
    const f = this.nextFault("delete");
    if (FakeCalendar.sentNothing(f)) {
      this.unrecord(entry);
      return FakeCalendar.faultOutcome(f!)!;
    }
    if (f === "late_timeout" || f === "late_5xx") this.hold({ op: "delete", calendarId, eventId });
    const apply = (): ProviderOutcome<null> => {
      // Like Google: an event that is already gone is "gone", not an error the caller must handle.
      if (this.calendars.get(calendarId)?.delete(eventId)) this.cancelledIds.add(`${calendarId}\u0000${eventId}`);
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
  patchEvent(calendarId: string, eventId: string, change: { startsAt: string; endsAt: string; timeZone: string; stamp?: EventStamp }, signal?: AbortSignal) {
    return this.fake.patchEvent(this.k(calendarId), eventId, change, signal);
  }
  listEvents(calendarId: string, query: ListQuery, signal?: AbortSignal) {
    return this.fake.listEvents(this.k(calendarId), query, signal);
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
    listEvents: (c, q, signal) => watch(() => inner.listEvents(c, q, signal)),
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
  /** The next `n` lookups of a ready connection answer `unavailable` (the resolver is not ready), then it works again. */
  failNextLookups: (n: number) => void;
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
  let lookupFaults = 0;
  const scopeOf = (connectionId: string) => (options.scoped ? connectionId : "");
  const handle = async (c: { connectionId: string; calendarId: string }): Promise<CalendarLookup> => {
    if (unavailable.has(c.connectionId) || lookupFaults > 0) {
      if (!unavailable.has(c.connectionId)) lookupFaults -= 1;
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
    failNextLookups: (n) => void (lookupFaults = n),
  };
}
