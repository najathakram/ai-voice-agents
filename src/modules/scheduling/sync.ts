import type { SupabaseClient } from "@supabase/supabase-js";
import { readPagesById } from "@/lib/read-pages";
import type { CalendarProvider, CalendarResolver, EventSnapshot, ListedEvent, ProviderOutcome } from "./provider";

/**
 * The calendar sync (P26, decision O2: the desired-state reconciler). The visit's row is the only truth. One pure
 * planner (`planCalendar`) compares the rows with what Google shows and names one action per event; two runners carry
 * the actions out: `syncVisit` for one visit (inline after a request, and the job's list of dirty visits) and
 * `reconcileCalendar` for one listing of one calendar. The database function `calendar_sync_record_service` is the only
 * place a visit becomes confirmed by the calendar and the only writer of `synced_version`; this file never decides that,
 * it only tells the function what it saw.
 *
 * Rules (each has a test that fails without it):
 *  - an event is ours to touch only when its id parses as `eventIdFor(visit, gen)` for a visit of this tenant;
 *  - the current generation is patched only on the visit's own calendar; a lower generation is deleted only after the
 *    current one is synced; any generation of a cancelled, failed or expired visit is deleted;
 *  - absence in a list never counts: a missing event is looked up by its exact id before anybody is asked;
 *  - a person's edit is never overwritten silently: one card, and the job puts it back only 60 minutes before the visit;
 *  - a listing that did not finish (a page missing) decides nothing;
 *  - writes send no attendees and no notifications (the adapter sets `sendUpdates=none`).
 */

type Json = Record<string, unknown>;

/** The event id of a visit's generation: the visit uuid without hyphens plus two hex digits. */
export const eventIdFor = (appointmentId: string, gen = 0): string => appointmentId.replaceAll("-", "") + gen.toString(16).padStart(2, "0");

const ID = /^([0-9a-f]{32})([0-9a-f]{2})$/;
/** The visit uuid and generation an event id stands for, or null when it is not one of ours. */
export function parseEventId(id: string): { visitId: string; gen: number } | null {
  const m = ID.exec(id);
  if (!m) return null;
  const h = m[1]!;
  return { visitId: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`, gen: parseInt(m[2]!, 16) };
}

const DEAD = new Set(["cancelled", "failed", "expired"]);
/** Problems after which nothing more is written to Google for the visit until a person answers (or never, for `off`). */
const BLOCKING = new Set(["edited_in_google", "removed_in_google", "duplicate", "refused", "off"]);
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- the planner

export interface PlanVisit {
  id: string;
  status: string;
  /** The provider calendar id of the visit's connection; null when it has none. */
  calendarId: string | null;
  gen: number;
  version: number;
  synced: number | null;
  problem: string | null;
  startsAt: string;
  endsAt: string;
}

export interface PlanEvent {
  id: string;
  startsAt: string | null;
  endsAt: string | null;
  tenant: string | null;
  version: number | null;
  cancelled: boolean;
}

export type Plan =
  | { action: "none"; eventId?: string; visitId?: string }
  | { action: "record"; visitId: string; eventId: string; startsAt: string; endsAt: string; restamp: boolean }
  | { action: "patch"; visitId: string; eventId: string }
  | { action: "delete"; visitId: string; eventId: string }
  | { action: "ask"; visitId: string; eventId?: string; problem: "edited_in_google" | "duplicate"; seen?: { startsAt: string; endsAt: string } }
  | { action: "probe"; visitId: string };

export interface PlanContext {
  tenantId: string;
  calendarId: string;
  /** True only when every page of the listing was read. */
  complete: boolean;
}

const at = (s: string | null): number | null => {
  if (!s) return null;
  const n = Date.parse(s);
  return Number.isFinite(n) ? n : null;
};
const same = (a: string | null, b: string | null): boolean => at(a) !== null && at(a) === at(b);

/**
 * What to do about each event of one calendar's listing, and which visits need a look by id. Pure: the same rows and
 * events always give the same actions. One entry per event (a repeated id is ONE entry) and one per visit that has no
 * event in the listing at all.
 */
export function planCalendar(visits: readonly PlanVisit[], events: readonly PlanEvent[], now: Date, ctx: PlanContext): Plan[] {
  const byId = new Map(visits.map((v) => [v.id, v]));
  const plans: Plan[] = [];
  const seenIds = new Map<string, number>();
  for (const e of events) seenIds.set(e.id, (seenIds.get(e.id) ?? 0) + 1);
  const done = new Set<string>();
  const listed = new Set<string>();

  for (const e of events) {
    if (done.has(e.id)) continue;
    done.add(e.id);
    const parsed = parseEventId(e.id);
    const visit = parsed ? byId.get(parsed.visitId) : undefined;
    if (parsed) listed.add(parsed.visitId);
    const none: Plan = { action: "none", eventId: e.id, ...(visit ? { visitId: visit.id } : {}) };
    if (!ctx.complete || !parsed || !visit || e.cancelled) {
      plans.push(none);
      continue;
    }
    // Another tenant's stamp on an id that parses as ours is not ours to touch.
    if (e.tenant !== null && e.tenant !== ctx.tenantId) {
      plans.push(none);
      continue;
    }
    if (DEAD.has(visit.status)) {
      plans.push({ action: "delete", visitId: visit.id, eventId: e.id });
      continue;
    }
    if (parsed.gen > visit.gen) {
      plans.push(none);
      continue;
    }
    if (parsed.gen < visit.gen) {
      // A visit with no calendar wants no copy anywhere; one with a calendar keeps the older copy until the current one is synced.
      plans.push(visit.calendarId === null || visit.synced === visit.version ? { action: "delete", visitId: visit.id, eventId: e.id } : none);
      continue;
    }
    // The current generation.
    if (visit.calendarId === null) {
      plans.push({ action: "delete", visitId: visit.id, eventId: e.id });
      continue;
    }
    if (visit.calendarId !== ctx.calendarId) {
      plans.push(none);
      continue;
    }
    if ((seenIds.get(e.id) ?? 0) > 1) {
      plans.push(BLOCKING.has(visit.problem ?? "") ? none : { action: "ask", visitId: visit.id, eventId: e.id, problem: "duplicate" });
      continue;
    }
    if (BLOCKING.has(visit.problem ?? "")) {
      plans.push(none);
      continue;
    }
    if (same(e.startsAt, visit.startsAt) && same(e.endsAt, visit.endsAt)) {
      // The calendar shows what the row asks. If the copy was behind, this is the proof: record it (an event of an older
      // version, with no stamp or another one, gets the stamp in the same step).
      plans.push(
        visit.synced === visit.version
          ? none
          : { action: "record", visitId: visit.id, eventId: e.id, startsAt: e.startsAt!, endsAt: e.endsAt!, restamp: e.tenant !== ctx.tenantId || e.version !== visit.version },
      );
      continue;
    }
    // The times differ. An older stamp (or none) means our own late or stale write: repair silently. Our newest stamp
    // with other times means a person moved it: ask, and write nothing for this visit.
    if (e.version === null || e.version < visit.version) plans.push({ action: "patch", visitId: visit.id, eventId: e.id });
    else if (e.startsAt && e.endsAt) plans.push({ action: "ask", visitId: visit.id, eventId: e.id, problem: "edited_in_google", seen: { startsAt: e.startsAt, endsAt: e.endsAt } });
    else plans.push(none);
  }

  // Visits with no event in the listing: only a clean, live visit on this calendar that the window covers is looked up by id.
  const from = now.getTime() - DAY_MS;
  for (const v of visits) {
    if (listed.has(v.id)) continue;
    const clean = v.synced === v.version && !BLOCKING.has(v.problem ?? "");
    const live = !DEAD.has(v.status) && v.status !== "held";
    const inWindow = (at(v.endsAt) ?? 0) >= from;
    plans.push(ctx.complete && clean && live && inWindow && v.calendarId === ctx.calendarId ? { action: "probe", visitId: v.id } : { action: "none", visitId: v.id });
  }
  return plans;
}

// ---------------------------------------------------------------- deps and small helpers

export interface SyncDeps {
  service: SupabaseClient;
  resolve: CalendarResolver;
}

export interface SyncOptions {
  /** An inline call (a request is waiting): skipped while the connection is in backoff. The job's calls are not. */
  inline?: boolean;
}

interface Loaded {
  id: string;
  status: string;
  gen: number;
  version: number;
  synced: number | null;
  problem: string | null;
  connectionId: string | null;
  calendarId: string | null;
  connectionStatus: string | null;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  summary: string;
  location: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const iso = (v: unknown): string => {
  const s = str(v);
  const n = s ? Date.parse(s) : NaN;
  return Number.isFinite(n) ? new Date(n).toISOString() : (s ?? "");
};

async function load(service: SupabaseClient, tenantId: string, id: string): Promise<Loaded | null> {
  const r = await service.rpc("calendar_sync_load_service", { p_tenant_id: tenantId, p_id: id });
  const d = r.data as Json | null;
  if (r.error || !d || typeof d.error === "string") return null;
  // A field the decision rests on that is absent is unknown, never its default (L-048): "no connection" is `null`, not a
  // missing key; a missing status, generation or version is not 0.
  if (typeof d.status !== "string" || num(d.gen) === null || num(d.version) === null || !("connection_id" in d)) return null;
  return {
    id,
    status: str(d.status) ?? "",
    gen: num(d.gen) ?? 0,
    version: num(d.version) ?? 0,
    synced: num(d.synced_version),
    problem: str(d.sync_problem),
    connectionId: str(d.connection_id),
    calendarId: str(d.calendar_id),
    connectionStatus: str(d.connection_status),
    startsAt: iso(d.starts_at),
    endsAt: iso(d.ends_at),
    timeZone: str(d.time_zone) ?? "UTC",
    summary: str(d.summary) ?? "Visit",
    location: str(d.location),
  };
}

type RecordArgs = { kind: "present" | "removed" | "problem" | "bump_gen"; startsAt?: string; endsAt?: string; problem?: string };

/** Tells the database what the calendar showed. The answer says whether it was taken (`recorded`) or was stale. */
async function record(service: SupabaseClient, tenantId: string, v: Pick<Loaded, "id" | "version" | "connectionId" | "gen">, a: RecordArgs): Promise<Json | null> {
  const r = await service.rpc("calendar_sync_record_service", {
    p_tenant_id: tenantId,
    p_id: v.id,
    p_version: v.version,
    p_connection_id: v.connectionId,
    p_gen: v.gen,
    p_kind: a.kind,
    p_starts_at: a.startsAt ?? null,
    p_ends_at: a.endsAt ?? null,
    p_problem: a.problem ?? null,
  });
  return r.error ? null : (r.data as Json | null);
}

/**
 * Tells the database a try failed or worked. A failure with `id` also puts that visit on its own clock (1, 2, 4, 8, 10
 * minutes). The connection's backoff is charged unless `visitOnly`: only a failure that says something about the
 * connection (no tokens, revoked, rate limit, timeout, 5xx) may hold every other visit on it.
 */
const note = (service: SupabaseClient, tenantId: string, connectionId: string | null, ok: boolean, id?: string, visitOnly = false) =>
  connectionId
    ? service.rpc("calendar_sync_note_service", { p_tenant_id: tenantId, p_connection_id: connectionId, p_ok: ok, p_id: id ?? null, p_visit_only: visitOnly }).then(() => undefined, () => undefined)
    : Promise.resolve();

/** A refusal of this one visit (a documented 4xx) says nothing about the connection. Everything else unclear does. */
const aboutVisitOnly = (out: ProviderOutcome<unknown>): boolean => out.kind === "failed";

/** Is the connection waiting out a backoff right now? An unreadable answer is "no". */
export async function inBackoff(service: SupabaseClient, tenantId: string, connectionId: string): Promise<boolean> {
  const r = await service.rpc("calendar_sync_backoff_service", { p_tenant_id: tenantId, p_connection_id: connectionId });
  return !r.error && r.data === true;
}

const stampOf = (v: Pick<Loaded, "version">, tenantId: string) => ({ tenant: tenantId, version: v.version });
const timesOf = (v: Loaded) => ({ startsAt: v.startsAt, endsAt: v.endsAt, timeZone: v.timeZone });
const ours = (snap: Pick<EventSnapshot, "tenant">, tenantId: string): boolean => snap.tenant == null || snap.tenant === tenantId;

// ---------------------------------------------------------------- one visit

/**
 * Brings one visit's event to what its row asks, as far as one pass can. Never decides that the visit is confirmed: it
 * tells `record` what Google answered. Every failure is noted (the connection backs off 1, 2, 4, 8, 10 minutes) and left
 * to the next run. Returns nothing; read the visit's state afterwards.
 */
export async function syncVisit(deps: SyncDeps, tenantId: string, visitId: string, options: SyncOptions = {}): Promise<void> {
  const v = await load(deps.service, tenantId, visitId);
  if (!v || v.status === "held") return;
  if (!v.connectionId || !v.calendarId || v.connectionStatus !== "connected") return;
  if (v.synced === v.version) return; // the copy is current (a dead visit's event is already gone)
  if (!DEAD.has(v.status) && v.problem !== null && BLOCKING.has(v.problem)) return;
  // The backoff gate and the connection read do not depend on each other: ask together. A connection in backoff makes no provider call.
  const [backedOff, lookup] = await Promise.all([options.inline ? inBackoff(deps.service, tenantId, v.connectionId) : false, deps.resolve.forConnection(tenantId, v.connectionId)]);
  if (backedOff) return;
  if (lookup.kind !== "ready") {
    await note(deps.service, tenantId, v.connectionId, false, v.id);
    return;
  }
  const p = lookup.handle.provider;
  const calendarId = lookup.handle.calendarId;
  const eventId = eventIdFor(v.id, v.gen);

  if (DEAD.has(v.status)) {
    const out = await p.deleteEvent(calendarId, eventId);
    if (out.kind === "ok" || out.kind === "not_found") {
      await Promise.all([record(deps.service, tenantId, v, { kind: "removed" }), note(deps.service, tenantId, v.connectionId, true)]);
    } else await note(deps.service, tenantId, v.connectionId, false, v.id, aboutVisitOnly(out));
    return;
  }

  // A generation that was synced before has its event: patch it. A new generation is created.
  if (v.synced !== null && v.synced !== undefined) {
    const out = await p.patchEvent(calendarId, eventId, { ...timesOf(v), stamp: stampOf(v, tenantId) });
    await afterWrite(deps, tenantId, v, out, "patch", () => p.getEvent(calendarId, eventId));
    return;
  }
  const out = await p.createEvent(calendarId, {
    id: eventId,
    summary: v.summary,
    location: v.location,
    ...timesOf(v),
    stamp: stampOf(v, tenantId),
  });
  if (out.kind === "duplicate") {
    await adoptExisting(deps, tenantId, v, p, calendarId, eventId);
    return;
  }
  await afterWrite(deps, tenantId, v, out, "create");
}

/**
 * What a create or a patch answered: a 2xx is recorded; a vanished event under a patch is a person's delete; anything else waits.
 * A patch on an event a person deleted answers `unknown` (Google returns a cancelled body), so `lookup` asks once: only a
 * definite `not_found` is a delete. A timed-out or refused patch is not looked up (its outcome is not settled).
 */
async function afterWrite(
  deps: SyncDeps,
  tenantId: string,
  v: Loaded,
  out: ProviderOutcome<EventSnapshot>,
  op: "create" | "patch",
  lookup?: () => Promise<ProviderOutcome<EventSnapshot>>,
): Promise<void> {
  if (out.kind === "ok" && out.value.startsAt && out.value.endsAt) {
    // The record and the connection's "worked" note touch different rows: send them together.
    await Promise.all([record(deps.service, tenantId, v, { kind: "present", startsAt: out.value.startsAt, endsAt: out.value.endsAt }), note(deps.service, tenantId, v.connectionId, true)]);
    return;
  }
  const gone = out.kind === "not_found" || (out.kind === "unknown" && !out.timedOut && !out.denied && (await lookup?.())?.kind === "not_found");
  if (gone && op === "patch") {
    await record(deps.service, tenantId, v, { kind: "problem", problem: "removed_in_google" });
    await note(deps.service, tenantId, v.connectionId, true);
    return;
  }
  await note(deps.service, tenantId, v.connectionId, false, v.id, aboutVisitOnly(out));
}

/** The create answered 409: the id is used. Look at that exact id and decide (decision, "Confirm"). */
async function adoptExisting(deps: SyncDeps, tenantId: string, v: Loaded, p: CalendarProvider, calendarId: string, eventId: string): Promise<void> {
  const got = await p.getEvent(calendarId, eventId);
  if (got.kind === "not_found" && got.cancelled) {
    // A cancelled event holds the id (a person deleted it): the next generation, written on the next run.
    await record(deps.service, tenantId, v, { kind: "bump_gen" });
    return;
  }
  if (got.kind !== "ok" || !got.value.startsAt || !got.value.endsAt || !ours(got.value, tenantId)) {
    // 404 after a 409 (Google may be catching up) or anything unclear: try again next run, no new generation. An event
    // that answers and is not ours (or has no times) is about this visit; no answer at all is about the connection.
    await note(deps.service, tenantId, v.connectionId, false, v.id, got.kind === "ok" || got.kind === "not_found" || aboutVisitOnly(got));
    return;
  }
  const snap = got.value;
  const timesMatch = same(snap.startsAt!, v.startsAt) && same(snap.endsAt!, v.endsAt);
  const stamped = snap.tenant === tenantId && snap.version === v.version;
  if (timesMatch && stamped) {
    await record(deps.service, tenantId, v, { kind: "present", startsAt: snap.startsAt!, endsAt: snap.endsAt! });
    return;
  }
  // Ours but not as we want it (a stamp-less event of an older version, or other times under an older stamp): one patch.
  const fixed = await p.patchEvent(calendarId, eventId, { ...timesOf(v), stamp: stampOf(v, tenantId) });
  if (fixed.kind === "ok" && fixed.value.startsAt && fixed.value.endsAt) {
    await record(deps.service, tenantId, v, { kind: "present", startsAt: fixed.value.startsAt, endsAt: fixed.value.endsAt });
    await note(deps.service, tenantId, v.connectionId, true);
  } else await note(deps.service, tenantId, v.connectionId, false, v.id, aboutVisitOnly(fixed));
}

// ---------------------------------------------------------------- one calendar

export interface ReconcileOptions {
  now?: () => Date;
  /** Calls are not started after this many milliseconds from the start of the listing. */
  budgetMs?: number;
  maxWrites?: number;
}

export interface ReconcileResult {
  listed: number;
  complete: boolean;
  writes: number;
  errors: number;
}

const WINDOW_AHEAD_DAYS = 400;
const MAX_PAGES = 20;

/**
 * One listing of one calendar (one tenant's events on it) and one plan from it. Run for a (tenant, calendar) pair; the
 * connection is any usable connection on that calendar. An incomplete listing makes no delete, no generation and no ask.
 */
export async function reconcileCalendar(deps: SyncDeps, tenantId: string, calendarId: string, connectionId: string, options: ReconcileOptions = {}): Promise<ReconcileResult> {
  const result: ReconcileResult = { listed: 0, complete: false, writes: 0, errors: 0 };
  const now = (options.now ?? (() => new Date()))();
  const started = Date.now();
  const budgetMs = options.budgetMs ?? 20_000;
  const lookup = await deps.resolve.forConnection(tenantId, connectionId);
  if (lookup.kind !== "ready") {
    await note(deps.service, tenantId, connectionId, false);
    return result;
  }
  const { provider } = lookup.handle;
  const gcal = lookup.handle.calendarId;

  const events: ListedEvent[] = [];
  let token: string | null = null;
  let complete = true;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    if (Date.now() - started > budgetMs) {
      complete = false;
      break;
    }
    const out = await provider.listEvents(gcal, {
      timeMin: new Date(now.getTime() - DAY_MS).toISOString(),
      timeMax: new Date(now.getTime() + WINDOW_AHEAD_DAYS * DAY_MS).toISOString(),
      privateProperty: `rcpt_tenant=${tenantId}`,
      pageToken: token,
      maxResults: 250,
    });
    if (out.kind !== "ok") {
      complete = false;
      break;
    }
    events.push(...out.value.events);
    token = out.value.nextPageToken;
    if (!token) break;
    if (page === MAX_PAGES - 1) complete = false;
  }
  result.listed = events.length;
  result.complete = complete;
  await note(deps.service, tenantId, connectionId, complete);
  if (!complete) result.errors += 1;

  const visits = await visitsFor(deps.service, tenantId, calendarId, connectionId, events, now);
  if (!visits) {
    // A read the plan depends on failed: decide nothing (an unreadable answer is not "nothing exists").
    result.errors += 1;
    return result;
  }
  if (visits.truncated) result.errors += 1;
  const planEvents = events.map((e): PlanEvent => ({ id: e.id, startsAt: e.startsAt, endsAt: e.endsAt, tenant: e.tenant, version: e.version, cancelled: e.cancelled }));
  const eventsById = new Map(planEvents.map((e) => [e.id, e]));
  const plans = planCalendar(visits.plan, planEvents, now, { tenantId, calendarId, complete });
  const byId = new Map(visits.plan.map((v) => [v.id, v]));
  const maxWrites = options.maxWrites ?? 100;

  /** A record call that got no answer (a database error) is an error of this pass; a stale answer is not. */
  const rec = async (v: Pick<Loaded, "id" | "version" | "connectionId" | "gen">, a: RecordArgs) => {
    if ((await record(deps.service, tenantId, v, a)) === null) result.errors += 1;
  };
  for (const plan of plans) {
    if (plan.action === "none") continue;
    if (result.writes >= maxWrites || Date.now() - started > budgetMs + 20_000) break;
    const pv = byId.get(plan.visitId);
    if (!pv) continue;
    const v = { id: pv.id, version: pv.version, connectionId: visits.connectionOf.get(pv.id) ?? null, gen: pv.gen };
    // A delete counts once it is sent: one that the fresh row cancels is not a write.
    result.writes += plan.action === "record" || plan.action === "ask" || plan.action === "delete" ? 0 : 1;
    switch (plan.action) {
      case "record": {
        await rec(v, { kind: "present", startsAt: plan.startsAt, endsAt: plan.endsAt });
        if (plan.restamp) {
          const full = await load(deps.service, tenantId, pv.id);
          if (full && full.version === pv.version) await provider.patchEvent(gcal, plan.eventId, { ...timesOf(full), stamp: stampOf(full, tenantId) });
        }
        break;
      }
      case "patch": {
        const full = await load(deps.service, tenantId, pv.id);
        if (!full) result.errors += 1; // an unreadable row is not a changed one
        if (!full || full.version !== pv.version) break;
        const out = await provider.patchEvent(gcal, plan.eventId, { ...timesOf(full), stamp: stampOf(full, tenantId) });
        if (out.kind === "ok" && out.value.startsAt && out.value.endsAt) await rec(v, { kind: "present", startsAt: out.value.startsAt, endsAt: out.value.endsAt });
        else result.errors += 1;
        break;
      }
      case "delete": {
        // A delete planned because the visit has NO calendar rests on a row read before the listing finished. At generation
        // 255 a visit that gets its calendar back takes no new generation, so that copy would be its current event. Read
        // the row again just before the call and plan again from it: the delete goes ahead only if the planner still
        // wants it. An unreadable or incomplete answer is unknown, never "still none" (L-048).
        const checked = pv.calendarId === null && !DEAD.has(pv.status);
        if (checked) {
          const fresh = await load(deps.service, tenantId, pv.id);
          const ev = eventsById.get(plan.eventId);
          const asPlanned = fresh && ev ? planVisitOf(fresh, visits.onThis, calendarId) : null;
          if (!fresh || !ev || !asPlanned) {
            result.errors += 1;
            break;
          }
          const again = planCalendar([asPlanned], [ev], now, { tenantId, calendarId, complete });
          // The current copy of a visit that now belongs to ANOTHER calendar is a stray here (only at generation 255 can the
          // generation stay the same across a move): the planner leaves it alone, this delete does not.
          const strayHere = !DEAD.has(fresh.status) && fresh.connectionId !== null && !visits.onThis.has(fresh.connectionId) && parseEventId(plan.eventId)?.gen === fresh.gen;
          if (!strayHere && !again.some((p) => p.action === "delete" && p.eventId === plan.eventId)) break;
        }
        result.writes += 1;
        const out = await provider.deleteEvent(gcal, plan.eventId);
        if (out.kind !== "ok" && out.kind !== "not_found") result.errors += 1;
        else if (DEAD.has(pv.status) && parseEventId(plan.eventId)?.gen === pv.gen) await rec(v, { kind: "removed" });
        else if (checked && out.kind === "ok") {
          // The visit may have got its calendar back between that read and the call, and a current event cannot be
          // written again under the same id: read the row once more. If the copy just deleted was its current one, a
          // person is asked (removed_in_google) and the pass reports an error: never a silent loss. What stays is the
          // time between the two reads and the call; the next run sees an ask, not a confirmed visit with no event.
          const after = await load(deps.service, tenantId, pv.id);
          const gone = parseEventId(plan.eventId);
          if (!after) result.errors += 1;
          else if (gone && !DEAD.has(after.status) && after.connectionId !== null && visits.onThis.has(after.connectionId) && gone.gen === after.gen) {
            result.errors += 1;
            await rec({ id: after.id, version: after.version, connectionId: after.connectionId, gen: after.gen }, { kind: "problem", problem: "removed_in_google" });
          }
        }
        break;
      }
      case "ask":
        await rec(v, { kind: "problem", problem: plan.problem, ...(plan.seen ?? {}) });
        break;
      case "probe": {
        const got = await provider.getEvent(gcal, eventIdFor(pv.id, pv.gen));
        if (got.kind === "not_found") await rec(v, { kind: "problem", problem: "removed_in_google" });
        else if (got.kind !== "ok") result.errors += 1;
        break;
      }
    }
  }
  return result;
}

/**
 * A freshly read row as the planner sees it. A connection on this calendar is this calendar; any other connection is
 * another calendar (which one does not matter to the planner). A connection whose calendar the row does not name is
 * unknown: null, so the caller decides nothing.
 */
function planVisitOf(v: Loaded, onThis: ReadonlySet<string>, calendarId: string): PlanVisit | null {
  let cal: string | null = null;
  if (v.connectionId !== null) {
    if (onThis.has(v.connectionId)) cal = calendarId;
    else if (v.calendarId !== null) cal = `${v.calendarId}#other`;
    else return null;
  }
  return { id: v.id, status: v.status, calendarId: cal, gen: v.gen, version: v.version, synced: v.synced, problem: v.problem, startsAt: v.startsAt, endsAt: v.endsAt };
}

interface VisitSet {
  plan: PlanVisit[];
  connectionOf: Map<string, string>;
  /** The connections that are this calendar (one calendar id under one account). */
  onThis: ReadonlySet<string>;
  /** Reads that came back short (a row cap was reached): the plan is partial, so the pass reports an error. */
  truncated: boolean;
}

const MINE_CAP = 2000;
const NAMED_CHUNK = 200;

/**
 * The visits the planner needs for one calendar: those on it, and those named by an event id in the listing. Fails
 * closed (L-048): any read error returns null and the pass decides nothing; a visit whose connection is missing from the
 * connections answer is left out (unknown is not "no calendar", so nothing is planned for it).
 */
async function visitsFor(service: SupabaseClient, tenantId: string, calendarId: string, connectionId: string, events: readonly ListedEvent[], now: Date): Promise<VisitSet | null> {
  const conns = await service.from("calendar_connections").select("id, provider_calendar_id, account_email").eq("tenant_id", tenantId);
  if (conns.error || !conns.data) return null;
  const all = conns.data as Array<{ id: string; provider_calendar_id: string; account_email: string | null }>;
  // A calendar is one calendar id under one account: two accounts that both call theirs "primary" are two calendars.
  const account = all.find((c) => c.id === connectionId)?.account_email ?? connectionId;
  const onThis = all.filter((c) => c.provider_calendar_id === calendarId && (c.account_email ?? c.id) === account).map((c) => c.id);
  const calOf = new Map(all.map((c) => [c.id, onThis.includes(c.id) ? c.provider_calendar_id : `${c.provider_calendar_id}#${c.account_email ?? c.id}`]));
  const columns = "id, status, calendar_connection_id, calendar_event_gen, sync_version, synced_version, sync_problem, starts_at, ends_at";
  const found: Json[] = [];
  let truncated = false;
  if (onThis.length) {
    const since = new Date(now.getTime() - DAY_MS).toISOString();
    const mine = await readPagesById<Json & { id: string }>((after, size) => {
      const query = service.from("appointments").select(columns).eq("tenant_id", tenantId).in("calendar_connection_id", onThis).gte("ends_at", since).order("id").limit(size);
      return after ? query.gt("id", after) : query;
    }, MINE_CAP);
    if (!mine) return null;
    if (mine.capped) truncated = true;
    found.push(...mine.rows);
  }
  const named = [...new Set(events.map((e) => parseEventId(e.id)?.visitId).filter((x): x is string => !!x))];
  for (let i = 0; i < named.length; i += NAMED_CHUNK) {
    const extra = await service.from("appointments").select(columns).eq("tenant_id", tenantId).in("id", named.slice(i, i + NAMED_CHUNK));
    if (extra.error || !extra.data) return null;
    found.push(...(extra.data as Json[]));
  }
  const rows = new Map<string, Json>();
  for (const r of found) rows.set(String(r.id), r);
  const plan: PlanVisit[] = [];
  const connectionOf = new Map<string, string>();
  for (const r of rows.values()) {
    const cid = str(r.calendar_connection_id);
    // A connection the answer does not know is unknown, never "no calendar": leave the visit out, plan nothing for it.
    if (cid && !calOf.has(cid)) continue;
    if (cid) connectionOf.set(String(r.id), cid);
    plan.push({
      id: String(r.id),
      status: String(r.status),
      calendarId: cid ? (calOf.get(cid) ?? null) : null,
      gen: num(r.calendar_event_gen) ?? 0,
      version: num(r.sync_version) ?? 0,
      synced: num(r.synced_version),
      problem: str(r.sync_problem),
      startsAt: iso(r.starts_at),
      endsAt: iso(r.ends_at),
    });
  }
  return { plan, connectionOf, onThis: new Set(onThis), truncated };
}

/** Deletes the event of one earlier generation through the connection it was written on (best effort; the pass repairs a miss). */
export async function deleteOldGeneration(deps: SyncDeps, tenantId: string, connectionId: string, visitId: string, gen: number): Promise<boolean> {
  const lookup = await deps.resolve.forConnection(tenantId, connectionId);
  if (lookup.kind !== "ready") return false;
  const out = await lookup.handle.provider.deleteEvent(lookup.handle.calendarId, eventIdFor(visitId, gen));
  return out.kind === "ok" || out.kind === "not_found";
}
