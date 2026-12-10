import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type CalendarHandle,
  type CalendarLookup,
  type CalendarResolver,
  type EventInput,
  type EventSnapshot,
  type ProviderOutcome,
  sameInstant,
} from "./provider";
import { type AppointmentStatus, APPOINTMENT_STATUSES, isScheduleError, type ScheduleError } from "./types";

/**
 * The booking engine: every write to a visit, in the one order that keeps the database and the outside calendar
 * honest. No framework imports, so the integration tests drive it directly with the fake calendar.
 *
 * Rules this file exists to keep (each has a test that fails without it):
 *  - a visit is `confirmed` only on proof: no calendar connection for the person (our calendar is the record), or
 *    the provider answered that the event exists with the expected times. Not knowing is never proof and never a
 *    refusal;
 *  - one writer per visit: everything that talks to the provider about a visit first claims it (60 s), and every
 *    transition it then makes passes the claim token. A path that cannot claim does nothing but report;
 *  - the database function decides; this code never infers "booked". Every result carries the ACTUAL status;
 *  - no database transaction is open while a provider call runs (each RPC is its own short transaction);
 *  - a write that may have landed (`unknown`) is looked up by its event id before anything else; if that is still
 *    unclear the visit goes to `reconciliation_required` (it keeps blocking its slot);
 *  - only a definite provider refusal frees the slot (`failed`), a move is then reverted;
 *  - an event id is used once: a new event for a visit gets the next `external_seq`;
 *  - cancel deletes the outside event first, so a visit is never "cancelled" while its calendar entry still stands,
 *    unless the connection that holds the event is gone (then our calendar alone is the record, flagged `stale`).
 */

export interface Deps {
  /** A signed-in member's client: every write function checks membership itself. */
  user: SupabaseClient;
  /** Service-role client: only the *_service functions and tenant-scoped reads. Server code only. */
  service: SupabaseClient;
  resolve: CalendarResolver;
  /** Test seam: the clock. Used to tell whether a timed-out call's wait is over. */
  now?: () => Date;
}

export interface VisitOk {
  ok: true;
  id: string;
  status: AppointmentStatus;
  staffId: string;
  startsAt: string;
  endsAt: string;
  holdExpiresAt: string | null;
  /** A move is still waiting for the outside calendar. */
  pending: boolean;
  /** The outside calendar could not be changed to match: the screen says "Change it in Google Calendar by hand". */
  stale: boolean;
  /** The same request had already been done; nothing new was written. */
  replayed: boolean;
  /** For a move: where the visit was, so the screen can offer Undo (L-016). */
  previous?: { startsAt: string; staffId: string };
}

export interface VisitFail {
  ok: false;
  code: ScheduleError;
  /** The visit's actual status when the failure left it somewhere other than where it started. */
  status?: AppointmentStatus;
  id?: string;
}

export type VisitResult = VisitOk | VisitFail;

type Json = Record<string, unknown>;

const isStatus = (v: unknown): v is AppointmentStatus => typeof v === "string" && (APPOINTMENT_STATUSES as readonly string[]).includes(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
/** Postgres writes +00:00, the rest of the app compares ISO "Z" strings: normalise once, here. */
const ts = (v: unknown): string | undefined => {
  const s = str(v);
  if (!s) return undefined;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : s;
};

/** Turns one database function answer into a VisitResult. Unknown shapes are a plain failure. */
export function toVisitResult(answer: { data: unknown; error: { code?: string | null } | null }): VisitResult {
  if (answer.error) {
    // 40P01 deadlock and 40001 serialization failure are never "slot taken": the caller may simply try again.
    const code = answer.error.code;
    return { ok: false, code: code === "42501" ? "forbidden" : code === "22023" ? "invalid" : code === "40P01" || code === "40001" ? "busy" : "failed" };
  }
  const d = answer.data as Json | null;
  if (!d || typeof d !== "object") return { ok: false, code: "failed" };
  if (typeof d.error === "string") {
    return {
      ok: false,
      // Someone else holds the visit's claim right now: the same answer as a busy database.
      code: d.error === "not_claimed" || d.error === "recheck_pending" ? "busy" : isScheduleError(d.error) ? d.error : "failed",
      ...(isStatus(d.status) ? { status: d.status } : {}),
    };
  }
  const status = d.status;
  if (typeof d.id !== "string" || !isStatus(status)) return { ok: false, code: "failed" };
  const previous = d.previous as Json | undefined;
  return {
    ok: true,
    id: d.id,
    status,
    staffId: str(d.staff_id) ?? "",
    startsAt: ts(d.starts_at) ?? "",
    endsAt: ts(d.ends_at) ?? "",
    holdExpiresAt: ts(d.hold_expires_at) ?? null,
    pending: d.pending === true,
    stale: d.stale === true,
    replayed: d.replayed === true,
    ...(previous && ts(previous.starts_at) && str(previous.staff_id)
      ? { previous: { startsAt: ts(previous.starts_at)!, staffId: str(previous.staff_id)! } }
      : {}),
  };
}

// ---------------------------------------------------------------- hold

export interface HoldInput {
  tenantId: string;
  staffId: string;
  appointmentTypeId: string;
  startsAt: string;
  contactId?: string | null;
  leadId?: string | null;
  sourceCallId?: string | null;
  siteAddress?: string | null;
  notes?: string | null;
  holdMinutes?: number;
  idempotencyKey?: string | null;
}

/** Holds the slot (nothing is written to any outside calendar). The database refuses overlaps, whoever asks. */
export async function holdVisit(deps: Pick<Deps, "user">, input: HoldInput): Promise<VisitResult> {
  return toVisitResult(
    await deps.user.rpc("appointment_hold", {
      p_tenant_id: input.tenantId,
      p_staff_id: input.staffId,
      p_appointment_type_id: input.appointmentTypeId,
      p_starts_at: input.startsAt,
      p_contact_id: input.contactId ?? null,
      p_lead_id: input.leadId ?? null,
      p_source_call_id: input.sourceCallId ?? null,
      p_site_address: input.siteAddress ?? null,
      p_notes: input.notes ?? null,
      p_hold_minutes: input.holdMinutes ?? 15,
      p_idempotency_key: input.idempotencyKey ?? null,
    }),
  );
}

// ---------------------------------------------------------------- reading what the engine needs

export interface VisitFacts {
  id: string;
  tenantId: string;
  staffId: string;
  status: AppointmentStatus;
  startsAt: string;
  endsAt: string;
  siteAddress: string | null;
  externalCalendarId: string | null;
  externalEventId: string | null;
  externalConnectionId: string | null;
  externalSeq: number;
  externalStale: boolean;
  /** A call ran out of time: until this moment no lookup may conclude "not there", "old times" or "failed". */
  recheckAfter: string | null;
  recheckOp: "create" | "patch" | "delete" | null;
  pendingChange: { staff_id?: string; starts_at?: string; ends_at?: string } | null;
  summary: string;
  timeZone: string;
}

export async function loadFacts(service: SupabaseClient, tenantId: string, id: string): Promise<VisitFacts | null> {
  const { data, error } = await service
    .from("appointments")
    .select(
      "id, tenant_id, staff_id, status, starts_at, ends_at, site_address, external_calendar_id, external_event_id, external_connection_id, external_seq, external_stale, recheck_after, recheck_op, pending_change, appointment_types(name), contacts(name), tenants(timezone)",
    )
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as unknown as Json;
  const type = row.appointment_types as { name?: string } | null;
  const contact = row.contacts as { name?: string | null } | null;
  const tenant = row.tenants as { timezone?: string } | null;
  const typeName = type?.name ?? "Visit";
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    staffId: String(row.staff_id),
    status: row.status as AppointmentStatus,
    startsAt: new Date(String(row.starts_at)).toISOString(),
    endsAt: new Date(String(row.ends_at)).toISOString(),
    siteAddress: str(row.site_address) ?? null,
    externalCalendarId: str(row.external_calendar_id) ?? null,
    externalEventId: str(row.external_event_id) ?? null,
    externalConnectionId: str(row.external_connection_id) ?? null,
    externalSeq: typeof row.external_seq === "number" ? row.external_seq : 0,
    externalStale: row.external_stale === true,
    recheckAfter: str(row.recheck_after) ? new Date(String(row.recheck_after)).toISOString() : null,
    recheckOp: row.recheck_op === "create" || row.recheck_op === "patch" || row.recheck_op === "delete" ? row.recheck_op : null,
    pendingChange: (row.pending_change as VisitFacts["pendingChange"]) ?? null,
    summary: contact?.name ? `${typeName}: ${contact.name}` : typeName,
    timeZone: tenant?.timezone ?? "UTC",
  };
}

/**
 * The event id: the visit uuid without hyphens plus two hex digits of the visit's event counter. An event id is
 * used once (a deleted id cannot be relied on again), so a new event for the same visit gets the next counter.
 */
export const eventIdFor = (appointmentId: string, seq = 0): string => appointmentId.replaceAll("-", "") + seq.toString(16).padStart(2, "0");

function eventFor(f: VisitFacts, eventId: string): EventInput {
  return { id: eventId, summary: f.summary, location: f.siteAddress, startsAt: f.startsAt, endsAt: f.endsAt, timeZone: f.timeZone };
}

/** What the visit looks like to a path that could not (or need not) do anything: its actual state, read-only. */
function currentState(f: VisitFacts | null, id: string): VisitResult {
  if (!f) return { ok: false, code: "not_found" };
  if (f.status === "confirmed" || f.status === "completed" || f.status === "no_show") {
    return {
      ok: true,
      id,
      status: f.status,
      staffId: f.staffId,
      startsAt: f.startsAt,
      endsAt: f.endsAt,
      holdExpiresAt: null,
      pending: f.pendingChange !== null,
      stale: f.externalStale,
      replayed: true,
    };
  }
  return { ok: false, code: "busy", status: f.status, id };
}

// ---------------------------------------------------------------- claim (one writer per visit)

const CLAIM_SECONDS = 60;

export async function claimVisit(service: SupabaseClient, tenantId: string, id: string): Promise<string | null> {
  const token = randomUUID();
  const { data, error } = await service.rpc("appointment_claim_settle_service", {
    p_tenant_id: tenantId,
    p_id: id,
    p_token: token,
    p_seconds: CLAIM_SECONDS,
  });
  return !error && data === true ? token : null;
}

export async function releaseVisit(service: SupabaseClient, tenantId: string, id: string, token: string): Promise<void> {
  await service.rpc("appointment_release_settle_service", { p_tenant_id: tenantId, p_id: id, p_token: token });
}

/** Runs `run` while holding the visit's claim. Without the claim nothing is changed: the actual state comes back. */
export async function withClaim(
  deps: Pick<Deps, "service">,
  tenantId: string,
  id: string,
  run: (token: string) => Promise<VisitResult>,
): Promise<VisitResult> {
  const token = await claimVisit(deps.service, tenantId, id);
  if (!token) return currentState(await loadFacts(deps.service, tenantId, id), id);
  try {
    return await run(token);
  } finally {
    await releaseVisit(deps.service, tenantId, id, token).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- service transitions

const serviceCall = async (service: SupabaseClient, fn: string, args: Json): Promise<VisitResult> =>
  toVisitResult(await service.rpc(fn, args));

type FailCode = "provider_failed" | "auth_revoked";

async function markFailed(deps: Deps, tenantId: string, id: string, token: string, code: FailCode): Promise<VisitResult> {
  const r = await serviceCall(deps.service, "appointment_fail_service", { p_tenant_id: tenantId, p_id: id, p_token: token, p_code: code });
  // A refusal is a failure of the booking, whatever the database call itself answered.
  if (r.ok) return { ok: false, code: code === "auth_revoked" ? "calendar_unavailable" : "calendar_failed", status: r.status, id };
  return r;
}

/** How long a call that ran out of time stays unresolved: it may still be in flight at the provider (J1). */
export const RECHECK_SECONDS = 120;

type RecheckOp = "create" | "patch" | "delete";

interface ReconcileOptions {
  reason?: "outside_calendar_unknown" | "calendar_unavailable";
  /** A call ran out of time: no lookup may conclude anything until the wait is over. */
  recheck?: RecheckOp;
  /** A new event the step may have created (a move to another calendar): recorded so it is never left unreferenced. */
  written?: Written;
}

/** The event a step may have written: the visit records it when it is sent for checking. */
interface Written {
  connectionId: string;
  calendarId: string;
  eventId: string;
}

async function markReconcile(deps: Deps, tenantId: string, id: string, token: string, options: ReconcileOptions = {}): Promise<VisitResult> {
  const r = await serviceCall(deps.service, "appointment_reconcile_service", {
    p_tenant_id: tenantId,
    p_id: id,
    p_token: token,
    p_reason: options.reason ?? "outside_calendar_unknown",
    p_recheck_op: options.recheck ?? null,
    p_recheck_seconds: options.recheck ? RECHECK_SECONDS : null,
    p_connection_id: options.written?.connectionId ?? null,
    p_calendar_id: options.written?.calendarId ?? null,
    p_event_id: options.written?.eventId ?? null,
  });
  if (r.ok) return { ok: false, code: "calendar_unavailable", status: r.status, id };
  return r;
}

/** A new booking whose create ran out of time stays `pending_external`, and its lookups wait. */
async function recheckLater(deps: Deps, tenantId: string, id: string, token: string, op: RecheckOp): Promise<void> {
  await deps.service.rpc("appointment_recheck_service", { p_tenant_id: tenantId, p_id: id, p_token: token, p_recheck_op: op, p_seconds: RECHECK_SECONDS });
}

const clock = (deps: Pick<Deps, "now">): number => (deps.now ?? (() => new Date()))().getTime();

/** True while a timed-out call's wait is not over: nothing may be looked up to conclude anything yet. */
const waiting = (deps: Pick<Deps, "now">, f: VisitFacts): boolean => f.recheckAfter !== null && Date.parse(f.recheckAfter) > clock(deps);

/** Not confirmed yet and nothing wrong: the job tries again. */
const notYet = (status: AppointmentStatus, id: string): VisitFail => ({ ok: false, code: "calendar_unavailable", status, id });

// ---------------------------------------------------------------- one calendar write, with the unknown rule

type Step =
  | { done: true; snapshot: EventSnapshot }
  /** The provider has no such event (definite) after a write that may have landed. */
  | { done: false; why: "absent" }
  /** For a patch: the lookup showed the event still has its old times. */
  | { done: false; why: "reverted" }
  | { done: false; why: "unresolved" }
  /** The call ran out of time: it may still be in flight, so nothing may conclude "not there" until the wait is over. */
  | { done: false; why: "timed_out" }
  | { done: false; why: "failed" | "auth_revoked" | "rate_limited" | "unavailable" };

const timedOut = (out: ProviderOutcome<unknown>): boolean => out.kind === "unknown" && out.timedOut === true;

function matches(snapshot: EventSnapshot, startsAt: string, endsAt: string): boolean {
  return sameInstant(snapshot.startsAt, startsAt) && sameInstant(snapshot.endsAt, endsAt);
}

/** Outcomes that say nothing was written (or that nothing could be sent). */
function plain(out: ProviderOutcome<unknown>): Step | null {
  if (out.kind === "failed") return { done: false, why: "failed" };
  if (out.kind === "auth_revoked") return { done: false, why: "auth_revoked" };
  if (out.kind === "rate_limited") return { done: false, why: "rate_limited" };
  if (out.kind === "unavailable") return { done: false, why: "unavailable" };
  return null;
}

/**
 * Creates the event with the recorded id and these times. After `unknown` (a write that may have landed) the
 * event is looked up by its id: found with our times means done; definitely not there means `absent`; anything
 * else is `unresolved`. A create is never retried here.
 */
async function createNew(handle: CalendarHandle, eventId: string, f: VisitFacts): Promise<Step> {
  const { provider, calendarId } = handle;
  const out = await provider.createEvent(calendarId, eventFor(f, eventId));
  if (out.kind === "ok") return { done: true, snapshot: out.value };
  if (out.kind === "duplicate" || out.kind === "unknown") {
    const found = await provider.getEvent(calendarId, eventId);
    // Found with our times is proof, whenever it is looked up.
    if (found.kind === "ok" && matches(found.value, f.startsAt, f.endsAt)) return { done: true, snapshot: found.value };
    if (found.kind === "ok" && out.kind === "duplicate") {
      // Ours from an earlier try but with other times: put the right times on it.
      const fixed = await provider.patchEvent(calendarId, eventId, { startsAt: f.startsAt, endsAt: f.endsAt, timeZone: f.timeZone });
      if (fixed.kind === "ok" && matches(fixed.value, f.startsAt, f.endsAt)) return { done: true, snapshot: fixed.value };
      return { done: false, why: timedOut(fixed) ? "timed_out" : "unresolved" };
    }
    // "Not there" is only trusted when the create did not run out of time: a request still in flight may land after this lookup.
    if (timedOut(out)) return { done: false, why: "timed_out" };
    if (found.kind === "not_found" && out.kind === "unknown") return { done: false, why: "absent" };
    return { done: false, why: "unresolved" };
  }
  if (out.kind === "not_found") return { done: false, why: "unresolved" };
  return plain(out) ?? { done: false, why: "unresolved" };
}

/**
 * Changes the times of an existing event. After `unknown` the event's own times decide: the new times mean the
 * change landed, the old times mean it did not; anything else is `unresolved`. `not_found` at patch time means the
 * event is gone: the caller creates a new one under the next id.
 */
async function changeEvent(
  handle: CalendarHandle,
  own: OwnEvent,
  f: VisitFacts,
): Promise<Step | { done: false; why: "gone" }> {
  // Only through the connection and calendar the visit's event was recorded on (J5): any other handle is not this event's.
  if (handle.connectionId !== own.connectionId) return { done: false, why: "unresolved" };
  const { provider } = handle;
  const { calendarId, eventId } = own;
  const out = await provider.patchEvent(calendarId, eventId, { startsAt: f.startsAt, endsAt: f.endsAt, timeZone: f.timeZone });
  if (out.kind === "ok") return matches(out.value, f.startsAt, f.endsAt) ? { done: true, snapshot: out.value } : { done: false, why: "unresolved" };
  if (out.kind === "not_found") return { done: false, why: "gone" };
  if (out.kind === "unknown") {
    const found = await provider.getEvent(calendarId, eventId);
    if (found.kind === "ok") {
      if (matches(found.value, f.startsAt, f.endsAt)) return { done: true, snapshot: found.value };
      const old = f.pendingChange;
      // Old times are only trusted when the patch did not run out of time: a request still in flight may land later.
      if (!timedOut(out) && old?.starts_at && old.ends_at && matches(found.value, new Date(old.starts_at).toISOString(), new Date(old.ends_at).toISOString())) {
        return { done: false, why: "reverted" };
      }
    }
    return { done: false, why: timedOut(out) ? "timed_out" : "unresolved" };
  }
  return plain(out) ?? { done: false, why: "unresolved" };
}

/**
 * Deletes an event; "already gone" is success. After `unknown` it looks the event up before deciding.
 *  - `done`: the event is gone;
 *  - `timed_out`: the delete ran out of time, so it may still land: the visit needs checking (J1), nothing is forced;
 *  - `unavailable`: nothing could be sent (the caller asks whether the connection is dead, J2);
 *  - `wait`: anything else, nothing changed.
 */
type Removal = "done" | "timed_out" | "unavailable" | "wait";

/** Where a visit's existing event lives: the connection and calendar recorded on the visit, never the current handle's. */
interface OwnEvent {
  connectionId: string;
  calendarId: string;
  eventId: string;
}

function ownEvent(f: Pick<VisitFacts, "externalConnectionId" | "externalCalendarId" | "externalEventId">): OwnEvent | null {
  return f.externalConnectionId && f.externalCalendarId && f.externalEventId
    ? { connectionId: f.externalConnectionId, calendarId: f.externalCalendarId, eventId: f.externalEventId }
    : null;
}

async function removeEvent(handle: CalendarHandle, own: OwnEvent): Promise<Removal> {
  // "Already gone" counts as done only on the visit's own calendar and connection (J5): a 404 anywhere else says nothing.
  if (handle.connectionId !== own.connectionId) return "wait";
  const { provider } = handle;
  const { calendarId, eventId } = own;
  const out = await provider.deleteEvent(calendarId, eventId);
  if (out.kind === "ok" || out.kind === "not_found") return "done";
  if (out.kind === "unavailable") return "unavailable";
  if (out.kind === "unknown") {
    const found = await provider.getEvent(calendarId, eventId);
    // Gone is gone, whenever it is looked up: a delete is what we wanted.
    if (found.kind === "not_found") return "done";
    if (timedOut(out)) return "timed_out";
    if (found.kind === "ok") {
      const again = await provider.deleteEvent(calendarId, eventId);
      if (again.kind === "ok" || again.kind === "not_found") return "done";
      return timedOut(again) ? "timed_out" : "wait";
    }
  }
  return "wait";
}

/**
 * True when the connection can no longer be written to and changes go ahead in our calendar alone: withdrawn,
 * replaced, in error, or unavailable for 30 minutes without a break AND at least three failed attempts in that time.
 * The same rule as `private.connection_dead` in the database. A read error is "not dead": we do not know.
 */
export async function connectionIsDead(service: SupabaseClient, tenantId: string, connectionId: string, now: Date = new Date()): Promise<boolean> {
  const { data, error } = await service
    .from("calendar_connections")
    .select("status, unavailable_since, unavailable_count")
    .eq("tenant_id", tenantId)
    .eq("id", connectionId)
    .maybeSingle();
  if (error) return false;
  if (!data) return true;
  if (data.status === "revoked" || data.status === "replaced" || data.status === "error") return true;
  const since = data.unavailable_since ? Date.parse(String(data.unavailable_since)) : NaN;
  const attempts = typeof data.unavailable_count === "number" ? data.unavailable_count : 0;
  return Number.isFinite(since) && since < now.getTime() - 30 * 60_000 && attempts >= 3;
}

// ---------------------------------------------------------------- confirm (new visit)

/**
 * Confirms a held visit. With no calendar connected it is confirmed at once. With one, the engine writes the event
 * and the visit becomes `confirmed` only after the outside calendar has it. The result carries the actual status.
 */
export async function confirmVisit(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  const first = await deps.user.rpc("appointment_confirm", { p_tenant_id: tenantId, p_id: id });
  const data = first.data as Json | null;
  if (first.error || !data || data.needs_external !== true) return toVisitResult(first);
  return externalize(deps, tenantId, id);
}

/** held -> pending_external -> (provider write) -> confirmed | failed | reconciliation_required. */
export async function externalize(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  return withClaim(deps, tenantId, id, async (token) => {
    const begun = await deps.service.rpc("appointment_begin_external_service", { p_tenant_id: tenantId, p_id: id, p_token: token });
    const b = begun.data as Json | null;
    if (!begun.error && b && b.error === "no_calendar") {
      // The person's connection went away between Confirm and now: our calendar is the record after all.
      return toVisitResult(await deps.user.rpc("appointment_confirm", { p_tenant_id: tenantId, p_id: id }));
    }
    if (begun.error || !b || typeof b.error === "string") return toVisitResult(begun);
    return writeNew(deps, tenantId, id, token);
  });
}

/** Resumes a `pending_external` visit (the background job). Claims the visit itself. */
export async function settleNew(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  return withClaim(deps, tenantId, id, (token) => writeNew(deps, tenantId, id, token));
}

/** Writes the event of a pending_external visit and records the outcome. The caller holds the claim. */
async function writeNew(deps: Deps, tenantId: string, id: string, token: string): Promise<VisitResult> {
  const facts = await loadFacts(deps.service, tenantId, id);
  if (!facts) return { ok: false, code: "not_found" };
  // Nothing here may confirm a visit it did not itself just find waiting for its event.
  if (facts.status !== "pending_external") return currentState(facts, id);
  if (!facts.externalConnectionId || !facts.externalEventId) return markReconcile(deps, tenantId, id, token);
  // A create ran out of time earlier: until its wait is over nothing is looked up and nothing is concluded.
  if (waiting(deps, facts)) return notYet("pending_external", id);

  const lookup = await deps.resolve.forConnection(tenantId, facts.externalConnectionId);
  if (lookup.kind !== "ready") {
    // Not confirmed yet, nothing wrong: the job tries again. A connection that is gone for good (withdrawn, in
    // error, or unreachable for more than 30 minutes) will not come back by itself: a person decides.
    if (await connectionIsDead(deps.service, tenantId, facts.externalConnectionId)) {
      return markReconcile(deps, tenantId, id, token, { reason: "calendar_unavailable" });
    }
    return notYet("pending_external", id);
  }
  const handle = lookup.handle;

  // The wait is over: a lookup that starts now may conclude. Found with our times confirms; not there means the
  // create did not happen; anything else waits again.
  if (facts.recheckOp === "create") {
    const found = await handle.provider.getEvent(handle.calendarId, facts.externalEventId);
    if (found.kind === "ok" && matches(found.value, facts.startsAt, facts.endsAt)) {
      return serviceCall(deps.service, "appointment_confirm_service", {
        p_tenant_id: tenantId,
        p_id: id,
        p_token: token,
        p_connection_id: handle.connectionId,
        p_calendar_id: handle.calendarId,
        p_event_id: facts.externalEventId,
      });
    }
    if (found.kind === "not_found") return markFailed(deps, tenantId, id, token, "provider_failed");
    if (found.kind === "unknown") await recheckLater(deps, tenantId, id, token, "create");
    return notYet("pending_external", id);
  }

  const step = await createNew(handle, facts.externalEventId, facts);
  if (step.done) {
    return serviceCall(deps.service, "appointment_confirm_service", {
      p_tenant_id: tenantId,
      p_id: id,
      p_token: token,
      p_connection_id: handle.connectionId,
      p_calendar_id: handle.calendarId,
      p_event_id: facts.externalEventId,
    });
  }
  switch (step.why) {
    case "absent":
    case "failed":
      return markFailed(deps, tenantId, id, token, "provider_failed");
    case "auth_revoked":
      return markFailed(deps, tenantId, id, token, "auth_revoked");
    case "rate_limited":
      return notYet("pending_external", id);
    case "unavailable":
      // Nothing could be sent. A connection that is gone for good will not come back by itself: a person decides
      // (J2). One that may still recover is retried by a later run.
      if (await connectionIsDead(deps.service, tenantId, handle.connectionId)) {
        return markReconcile(deps, tenantId, id, token, { reason: "calendar_unavailable" });
      }
      return notYet("pending_external", id);
    case "timed_out":
      // Stays pending_external; the job looks again after the wait.
      await recheckLater(deps, tenantId, id, token, "create");
      return notYet("pending_external", id);
    default:
      return markReconcile(deps, tenantId, id, token);
  }
}

// ---------------------------------------------------------------- reconciliation_required, found at the provider

/**
 * A visit that needs checking: ask the provider. The event there with the expected times confirms it (new booking
 * or move to the same connection); a new booking whose event is definitely not there is `failed`. Anything else
 * stays for a person. The caller holds the claim.
 */
export async function settleUnclear(deps: Deps, tenantId: string, id: string, token: string): Promise<VisitResult> {
  const f = await loadFacts(deps.service, tenantId, id);
  if (!f) return { ok: false, code: "not_found" };
  if (f.status !== "reconciliation_required") return currentState(f, id);
  const unclear: VisitFail = { ok: false, code: "calendar_unavailable", status: f.status, id };
  if (!f.externalConnectionId || !f.externalEventId || !f.externalCalendarId) return unclear;
  // A call ran out of time: its wait is not over, so no lookup may conclude anything yet.
  if (waiting(deps, f)) return unclear;
  // A move to another person may have left an event on the old calendar: that needs a human.
  if (f.pendingChange?.staff_id && f.pendingChange.staff_id !== f.staffId) return unclear;

  const lookup = await deps.resolve.forConnection(tenantId, f.externalConnectionId);
  if (lookup.kind !== "ready") return unclear;
  // Only the visit's own calendar on the visit's own connection (J5).
  if (lookup.handle.connectionId !== f.externalConnectionId) return unclear;
  const found = await lookup.handle.provider.getEvent(f.externalCalendarId, f.externalEventId);
  if (found.kind === "ok" && matches(found.value, f.startsAt, f.endsAt)) {
    return serviceCall(deps.service, "appointment_resolve_found_service", {
      p_tenant_id: tenantId,
      p_id: id,
      p_token: token,
      p_connection_id: f.externalConnectionId,
      p_event_id: f.externalEventId,
    });
  }
  // A move whose patch did not land (the event still has the old times, looked up after the wait): undo the move.
  const old = f.pendingChange;
  if (
    found.kind === "ok" &&
    old?.starts_at &&
    old.ends_at &&
    matches(found.value, new Date(old.starts_at).toISOString(), new Date(old.ends_at).toISOString())
  ) {
    return serviceCall(deps.service, "appointment_resolve_found_service", {
      p_tenant_id: tenantId,
      p_id: id,
      p_token: token,
      p_connection_id: f.externalConnectionId,
      p_event_id: f.externalEventId,
      p_revert: true,
    });
  }
  // A new booking whose event is not there (looked up after any wait): the booking failed. A visit whose cancel was in
  // doubt is never failed: it was a real visit, the owner decides.
  if (found.kind === "not_found" && f.pendingChange === null && f.recheckOp !== "delete") {
    return markFailed(deps, tenantId, id, token, "provider_failed");
  }
  return unclear;
}

// ---------------------------------------------------------------- move

export interface MoveInput {
  tenantId: string;
  id: string;
  startsAt: string;
  /** Omit to keep the same person. */
  staffId?: string | null;
  /** What the screen last showed; the database refuses with `changed` if someone else moved it meanwhile. */
  expectedStartsAt?: string | null;
  expectedStaffId?: string | null;
}

/** Moves a visit. When an outside event is involved the move waits for that calendar, then is applied or undone. */
export async function moveVisit(deps: Deps, input: MoveInput): Promise<VisitResult> {
  const moved = await deps.user.rpc("appointment_move", {
    p_tenant_id: input.tenantId,
    p_id: input.id,
    p_starts_at: input.startsAt,
    p_staff_id: input.staffId ?? null,
    p_expected_starts_at: input.expectedStartsAt ?? null,
    p_expected_staff_id: input.expectedStaffId ?? null,
  });
  const result = toVisitResult(moved);
  if (!result.ok || !result.pending) return result;
  const token = await claimVisit(deps.service, input.tenantId, input.id);
  // Someone else (the job) is settling it already: the move is recorded and still waiting.
  if (!token) return result;
  try {
    const settled = await settleChange(deps, input.tenantId, input.id, token);
    // Keep `previous` so the screen can offer Undo even though the settle call has its own answer.
    return settled.ok && result.previous ? { ...settled, previous: result.previous } : settled;
  } finally {
    await releaseVisit(deps.service, input.tenantId, input.id, token).catch(() => undefined);
  }
}

/** Resumes a visit with a waiting move (the background job). Claims the visit itself. */
export async function resumeChange(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  return withClaim(deps, tenantId, id, (token) => settleChange(deps, tenantId, id, token));
}

/**
 * Brings the outside calendar in line with a visit that has a waiting move, then applies or undoes the move.
 * State-based (it re-reads the visit), so the request path and the job can both run it, twice if need be. The
 * caller holds the claim. Connections are compared by id, never by calendar id string.
 */
export async function settleChange(deps: Deps, tenantId: string, id: string, token: string): Promise<VisitResult> {
  const f = await loadFacts(deps.service, tenantId, id);
  if (!f) return { ok: false, code: "not_found" };
  if (f.status !== "confirmed" || !f.pendingChange) return currentState(f, id);

  const oldConn = f.externalConnectionId;
  const oldEvent = f.externalEventId;
  const oldCalendar = f.externalCalendarId;
  const hadEvent = oldConn !== null && oldEvent !== null && oldCalendar !== null;
  // The id a NEW event for this visit gets (the move reserved it by bumping the counter).
  const newEventId = eventIdFor(id, f.externalSeq);

  const apply = (conn: string | null, cal: string | null, ev: string | null, stale: boolean) =>
    serviceCall(deps.service, "appointment_apply_change_service", {
      p_tenant_id: tenantId,
      p_id: id,
      p_token: token,
      p_connection_id: conn,
      p_calendar_id: cal,
      p_event_id: ev,
      p_stale: stale,
    });

  const target: CalendarLookup = await deps.resolve.forStaff(tenantId, f.staffId);

  // The new person has no calendar: take the old event off its calendar, then the visit lives in ours alone.
  if (target.kind === "none") {
    if (!hadEvent) return apply(null, null, null, false);
    return leaveOld(deps, tenantId, id, token, f, () => apply(null, null, null, false), () => apply(null, null, null, true));
  }

  // A connection that cannot be written to: after the retry window the move goes ahead in our calendar alone when
  // the event stays where it was (same connection), and is undone when the new person's calendar would have
  // needed the event. Within the window the job tries again.
  const whenUnavailable = async (connectionId: string | null): Promise<VisitResult> => {
    const dead = connectionId ? await connectionIsDead(deps.service, tenantId, connectionId) : false;
    if (!dead) return notYet("confirmed", id);
    if (hadEvent && connectionId === oldConn) return apply(oldConn, oldCalendar, oldEvent, true);
    return revert(deps, tenantId, id, token, "unavailable");
  };
  if (target.kind === "unavailable") return whenUnavailable(target.connectionId);

  const handle = target.handle;
  // A NEW event may land even when the answer was unclear: a visit sent for checking records it (J7), so nothing the
  // owner decides later (Keep) can leave it unreferenced.
  const written: Written = { connectionId: handle.connectionId, calendarId: handle.calendarId, eventId: newEventId };
  // 1. The event is on this very connection: change its times (a new event, under the next id, if it is gone).
  if (hadEvent && handle.connectionId === oldConn) {
    const step = await changeEvent(handle, { connectionId: oldConn!, calendarId: oldCalendar!, eventId: oldEvent! }, f);
    if (step.done) return apply(handle.connectionId, handle.calendarId, oldEvent, false);
    if (step.why === "gone") {
      const created = await createNew(handle, newEventId, f);
      if (created.done) return apply(handle.connectionId, handle.calendarId, newEventId, false);
      return afterFailedStep(deps, tenantId, id, token, created, "create", () => whenUnavailable(handle.connectionId), written);
    }
    return afterFailedStep(deps, tenantId, id, token, step, "patch", () => whenUnavailable(handle.connectionId));
  }

  // 2. A different connection (or none held the event before): the new person's calendar gets the event first.
  const created = await createNew(handle, newEventId, f);
  if (!created.done) return afterFailedStep(deps, tenantId, id, token, created, "create", () => whenUnavailable(handle.connectionId), written);
  if (!hadEvent) return apply(handle.connectionId, handle.calendarId, newEventId, false);
  return leaveOld(
    deps,
    tenantId,
    id,
    token,
    f,
    () => apply(handle.connectionId, handle.calendarId, newEventId, false),
    () => apply(handle.connectionId, handle.calendarId, newEventId, true),
  );
}

/** Takes the event off the old connection. A connection that is gone for good leaves it behind (stale). */
async function leaveOld(
  deps: Deps,
  tenantId: string,
  id: string,
  token: string,
  f: VisitFacts,
  done: () => Promise<VisitResult>,
  leftBehind: () => Promise<VisitResult>,
): Promise<VisitResult> {
  if (!f.externalConnectionId || !f.externalEventId) return done();
  const old = await deps.resolve.forConnection(tenantId, f.externalConnectionId);
  if (old.kind === "ready") {
    const mine = ownEvent(f);
    const removed = mine ? await removeEvent(old.handle, mine) : "wait";
    if (removed === "done") return done();
    // Nothing could be sent: after the retry window the event is left behind (stale) instead of hanging.
    if (removed === "unavailable" && (await connectionIsDead(deps.service, tenantId, f.externalConnectionId))) return leftBehind();
    return notYet("confirmed", id);
  }
  if (await connectionIsDead(deps.service, tenantId, f.externalConnectionId)) return leftBehind();
  return notYet("confirmed", id);
}

/** A write step that did not finish: undo a refused move, leave an unclear one for checking, retry the rest. */
async function afterFailedStep(
  deps: Deps,
  tenantId: string,
  id: string,
  token: string,
  step: Step | { done: false; why: "gone" },
  op: "create" | "patch",
  whenUnavailable: () => Promise<VisitResult>,
  written?: Written,
): Promise<VisitResult> {
  if (step.done) return { ok: false, code: "failed", id };
  switch (step.why) {
    case "failed":
    case "auth_revoked":
    case "absent":
    case "reverted":
      return revert(deps, tenantId, id, token, step.why);
    case "rate_limited":
      return notYet("confirmed", id);
    case "unavailable":
      return whenUnavailable();
    case "timed_out":
      return markReconcile(deps, tenantId, id, token, { recheck: op, written });
    default:
      return markReconcile(deps, tenantId, id, token, { written });
  }
}

async function revert(deps: Deps, tenantId: string, id: string, token: string, why: string): Promise<VisitResult> {
  const r = await serviceCall(deps.service, "appointment_revert_change_service", { p_tenant_id: tenantId, p_id: id, p_token: token });
  if (r.ok && r.status === "confirmed") {
    return { ok: false, code: why === "auth_revoked" || why === "unavailable" ? "calendar_unavailable" : "calendar_failed", status: "confirmed", id };
  }
  // Old slot taken meanwhile: the visit keeps the new time and needs checking.
  if (r.ok) return { ok: false, code: "calendar_unavailable", status: r.status, id };
  return r;
}

// ---------------------------------------------------------------- cancel

/**
 * Cancels a visit. A visit with an outside event on a connection that can be written to loses the event first; if
 * that cannot be done the visit stays as it is and the caller is told, so no cancelled visit keeps an entry on
 * someone's calendar. When the connection that holds the event is gone (withdrawn, in error, unreachable for more
 * than 30 minutes) the visit is cancelled in our calendar alone and the result says `stale`.
 */
export async function cancelVisit(deps: Deps, tenantId: string, id: string, reason?: string | null): Promise<VisitResult> {
  const facts = await loadFacts(deps.service, tenantId, id);
  const needsEvent = facts && facts.status === "confirmed" && !facts.pendingChange && facts.externalEventId && facts.externalConnectionId;
  if (!needsEvent) {
    return toVisitResult(await deps.user.rpc("appointment_cancel", { p_tenant_id: tenantId, p_id: id, p_reason: reason ?? null, p_token: null }));
  }
  // The member's own client decides who may see or cancel it; an unknown or foreign id answers not_found below.
  const visible = await deps.user.from("appointments").select("id").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
  if (!visible.data) return { ok: false, code: "not_found" };

  const token = await claimVisit(deps.service, tenantId, id);
  if (!token) return currentState(await loadFacts(deps.service, tenantId, id), id);
  try {
    // The first read was only a guess: someone may have moved, cancelled or finished the visit before the claim was
    // ours. Only the facts read now, with the claim held, say which event to delete (J6).
    const held = await loadFacts(deps.service, tenantId, id);
    if (!held) return { ok: false, code: "not_found" };
    const mine = ownEvent(held);
    if (!(held.status === "confirmed" && !held.pendingChange && mine)) {
      // Nothing outside to remove under this claim (no event, or a move is waiting): the database decides, claim given back.
      await releaseVisit(deps.service, tenantId, id, token).catch(() => undefined);
      return toVisitResult(await deps.user.rpc("appointment_cancel", { p_tenant_id: tenantId, p_id: id, p_reason: reason ?? null, p_token: null }));
    }
    const lookup = await deps.resolve.forConnection(tenantId, mine.connectionId);
    if (lookup.kind === "ready") {
      const removed = await removeEvent(lookup.handle, mine);
      // The delete ran out of time: it may still land. The visit needs checking; nothing is forced either way (J1).
      if (removed === "timed_out") return await markReconcile(deps, tenantId, id, token, { recheck: "delete" });
      if (removed === "done") {
        return toVisitResult(await deps.user.rpc("appointment_cancel", { p_tenant_id: tenantId, p_id: id, p_reason: reason ?? null, p_token: token }));
      }
      // Nothing could be sent and the connection is gone for good: our calendar alone is the record (J2). Otherwise
      // the visit stays as it is and the person is told.
      if (removed !== "unavailable" || !(await connectionIsDead(deps.service, tenantId, mine.connectionId))) {
        return { ok: false, code: "calendar_unavailable", status: held.status, id };
      }
    }
    // Not ready: the event was not removed, so this path must not hold the claim as proof. Give the claim back and ask
    // without it: the database cancels (stale) only if the connection is gone for good, else `calendar_unavailable`.
    await releaseVisit(deps.service, tenantId, id, token).catch(() => undefined);
    return toVisitResult(await deps.user.rpc("appointment_cancel", { p_tenant_id: tenantId, p_id: id, p_reason: reason ?? null, p_token: null }));
  } finally {
    await releaseVisit(deps.service, tenantId, id, token).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- re-attach after a reconnect (J5)

/**
 * A visit flagged stale because its connection was replaced is pointed at the person's new connection only when the
 * visit's OWN event is found there: the new connection's calendar is the one recorded on the visit, and the event with
 * the recorded id has the visit's times. Not found, other times or another calendar: nothing changes and the visit
 * stays flagged for the owner. The caller holds the claim.
 */
export async function reattachVisit(deps: Deps, tenantId: string, id: string, token: string): Promise<VisitResult> {
  const f = await loadFacts(deps.service, tenantId, id);
  if (!f) return { ok: false, code: "not_found" };
  const mine = ownEvent(f);
  if (f.status !== "confirmed" || f.pendingChange || !f.externalStale || !mine) return currentState(f, id);
  const live = await deps.resolve.forStaff(tenantId, f.staffId);
  if (live.kind !== "ready" || live.handle.connectionId === mine.connectionId || live.handle.calendarId !== mine.calendarId) {
    return { ok: false, code: "calendar_unavailable", status: f.status, id };
  }
  const found = await live.handle.provider.getEvent(mine.calendarId, mine.eventId);
  if (found.kind !== "ok" || !matches(found.value, f.startsAt, f.endsAt)) {
    return { ok: false, code: "calendar_unavailable", status: f.status, id };
  }
  return serviceCall(deps.service, "appointment_reattach_service", {
    p_tenant_id: tenantId,
    p_id: id,
    p_token: token,
    p_connection_id: live.handle.connectionId,
  });
}

// ---------------------------------------------------------------- resolve (a person decides)

/** Owner or manager: keep a visit that needs checking (flagged stale), or cancel it. The database decides. */
export async function resolveVisit(deps: Pick<Deps, "user">, tenantId: string, id: string, choice: "keep" | "cancel"): Promise<VisitResult> {
  return toVisitResult(await deps.user.rpc("appointment_resolve", { p_tenant_id: tenantId, p_id: id, p_choice: choice }));
}

// ---------------------------------------------------------------- finish

export async function finishVisit(
  deps: Pick<Deps, "user">,
  tenantId: string,
  id: string,
  outcome: "completed" | "no_show" | "confirmed",
): Promise<VisitResult> {
  return toVisitResult(await deps.user.rpc("appointment_finish", { p_tenant_id: tenantId, p_id: id, p_outcome: outcome }));
}
