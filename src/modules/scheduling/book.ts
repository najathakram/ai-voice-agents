import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type CalendarProvider, type CalendarResolver, type ProviderOutcome, type EventSnapshot } from "./provider";
import { type AppointmentStatus, APPOINTMENT_STATUSES, type CalendarState, isScheduleError, type ScheduleError } from "./types";

/**
 * The booking engine. The database holds a LEDGER of what we know about every event on an outside calendar
 * (`calendar_events`, append-only), derives what each event should be from the visit itself, and decides every next
 * step in one SQL table (`calendar_event_begin_service`). This file only performs the one action the database names and
 * reports what the provider answered. No framework imports, so the integration tests drive it with the fake calendar.
 *
 * Rules this file exists to keep (each has a test that fails without it):
 *  - the engine never decides: it performs `begin`'s action and nothing else, and tells `record` what it saw. A visit is
 *    confirmed, failed or flagged only by the database, from the ledger. Not knowing is never an answer;
 *  - one writer per visit: everything that talks to the provider about a visit holds its claim, and every step passes
 *    the claim token. A path that cannot claim does nothing but report;
 *  - a step uses only what `begin` returned (connection, calendar, event id): never the person's current calendar,
 *    so an event is only ever touched where it was written (H5);
 *  - a call that ran out of time is `timed_out`, never "absent": the database then waits 2 minutes before any lookup may
 *    say "not there", and every send is guarded by the call budget's abort signal;
 *  - no automatic revert: a move is final in our records the moment the database accepts it; the calendar follows;
 *  - no database transaction is open while a provider call runs (each RPC is its own short transaction).
 */

export interface Deps {
  /** A signed-in member's client: every write function checks membership itself. */
  user: SupabaseClient;
  /** Service-role client: only the *_service functions and tenant-scoped reads. Server code only. */
  service: SupabaseClient;
  resolve: CalendarResolver;
}

export interface VisitOk {
  ok: true;
  id: string;
  status: AppointmentStatus;
  staffId: string;
  startsAt: string;
  endsAt: string;
  holdExpiresAt: string | null;
  /** The outside calendar has not caught up yet (our records are already final). */
  pending: boolean;
  /** The outside calendar needs a person: "Change it in Google Calendar by hand". */
  stale: boolean;
  calendar: CalendarState;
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
      code: d.error === "not_claimed" ? "busy" : isScheduleError(d.error) ? d.error : "failed",
      ...(isStatus(d.status) ? { status: d.status } : {}),
    };
  }
  const status = d.status;
  if (typeof d.id !== "string" || !isStatus(status)) return { ok: false, code: "failed" };
  const previous = d.previous as Json | undefined;
  const calendar: CalendarState = d.calendar === "syncing" || d.calendar === "synced" || d.calendar === "needs_person" ? d.calendar : "none";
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
    calendar,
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

/**
 * The event id: the visit uuid without hyphens plus two hex digits of the ledger row's `seq`. The database generates it
 * (`calendar_events.event_id`); this copy is for tests only.
 */
export const eventIdFor = (appointmentId: string, seq = 0): string => appointmentId.replaceAll("-", "") + seq.toString(16).padStart(2, "0");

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

/** Runs `run` while holding the visit's claim; null when somebody else holds it (nothing is changed then). */
export async function withClaim<T>(deps: Pick<Deps, "service">, tenantId: string, id: string, run: (token: string) => Promise<T>): Promise<T | null> {
  const token = await claimVisit(deps.service, tenantId, id);
  if (!token) return null;
  try {
    return await run(token);
  } finally {
    await releaseVisit(deps.service, tenantId, id, token).catch(() => undefined);
  }
}

/** The visit as the database shows it, read only. A visit still waiting for its calendar is not a success. */
export async function visitState(deps: Pick<Deps, "service">, tenantId: string, id: string): Promise<VisitResult> {
  const r = toVisitResult(await deps.service.rpc("appointment_state_service", { p_tenant_id: tenantId, p_id: id }));
  if (!r.ok) return r;
  switch (r.status) {
    case "pending_external":
    case "reconciliation_required":
      return { ok: false, code: "calendar_unavailable", status: r.status, id };
    case "failed":
      return { ok: false, code: "calendar_failed", status: r.status, id };
    case "held":
      return { ok: false, code: "busy", status: r.status, id };
    case "expired":
      return { ok: false, code: "hold_expired", status: r.status, id };
    default:
      return r;
  }
}

// ---------------------------------------------------------------- one step on one ledger row

type Op = "create" | "get" | "patch" | "delete";
type Answer = "present" | "absent" | "refused" | "timed_out" | "in_doubt" | "no_access";

/** What `calendar_event_begin_service` decided, with the visit's times and words for a create. */
interface Begin {
  action: Op | "none" | "wait";
  row_id: string;
  connection_id: string;
  calendar_id: string;
  event_id: string;
  starts_at: string;
  ends_at: string;
  time_zone: string;
  summary: string;
  location: string | null;
}

interface Told {
  answer: Answer;
  startsAt?: string;
  endsAt?: string;
  reason?: string;
}

const present = (s: EventSnapshot): Told =>
  s.startsAt && s.endsAt ? { answer: "present", startsAt: s.startsAt, endsAt: s.endsAt } : { answer: "in_doubt" };

/** One lookup after a write whose answer was unclear: there, not there, or still unclear. */
async function lookup(p: CalendarProvider, b: Begin): Promise<Told> {
  const found = await p.getEvent(b.calendar_id, b.event_id);
  if (found.kind === "ok") return present(found.value);
  return found.kind === "not_found" ? { answer: "absent" } : { answer: "in_doubt" };
}

/** Sends the one action and maps what the provider said to what the database is told (the table is the brief's section 5). */
async function perform(p: CalendarProvider, b: Begin): Promise<Told> {
  const op = b.action as Op;
  const times = { startsAt: ts(b.starts_at)!, endsAt: ts(b.ends_at)!, timeZone: b.time_zone };
  const out: ProviderOutcome<EventSnapshot | null> =
    op === "create"
      ? await p.createEvent(b.calendar_id, { id: b.event_id, summary: b.summary, location: b.location, ...times })
      : op === "get"
        ? await p.getEvent(b.calendar_id, b.event_id)
        : op === "patch"
          ? await p.patchEvent(b.calendar_id, b.event_id, times)
          : await p.deleteEvent(b.calendar_id, b.event_id);
  switch (out.kind) {
    case "ok":
      return op === "delete" || !out.value ? { answer: "absent" } : present(out.value);
    case "not_found":
      return { answer: op === "create" ? "in_doubt" : "absent" };
    case "duplicate":
      return op === "create" ? lookup(p, b) : { answer: "in_doubt" };
    case "unknown":
      // Ran out of time: the request may still land, so nothing is looked up and nothing is concluded (J1).
      if (op === "get") return { answer: "in_doubt" };
      return out.timedOut ? { answer: "timed_out" } : lookup(p, b);
    case "failed": {
      if (op === "get") return { answer: "no_access" };
      return { answer: "refused", ...(out.reason && /^[A-Za-z]{1,40}$/.test(out.reason) ? { reason: out.reason } : {}) };
    }
    default:
      // auth_revoked, unavailable, rate_limited: nothing was written and nothing is known.
      return { answer: "no_access" };
  }
}

/**
 * Brings one ledger row one step (up to three) toward what the visit wants: ask the database what to do, do exactly
 * that, tell the database what came back. The caller holds the visit's claim. Stops at the first answer that is not
 * progress (`present` or `absent`), so a refusal or a doubt is never retried in a tight loop.
 */
export async function stepRow(deps: Pick<Deps, "service" | "resolve">, tenantId: string, rowId: string, token: string): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    // A create is stamped as sent the moment the database begins it. If its connection cannot be used right now nothing
    // would be sent, so do not begin it: the booking stays "never sent" and a dead connection concludes it cleanly.
    const peek = await deps.service.from("calendar_events").select("connection_id, sent_at, state").eq("tenant_id", tenantId).eq("id", rowId).maybeSingle();
    const first = peek.data as { connection_id: string; sent_at: string | null; state: string } | null;
    if (first && first.state === "unknown" && !first.sent_at && (await deps.resolve.forConnection(tenantId, first.connection_id)).kind !== "ready") return;
    const begun = await deps.service.rpc("calendar_event_begin_service", { p_tenant_id: tenantId, p_row_id: rowId, p_token: token });
    const begin = begun.data as (Begin & { error?: string }) | null;
    if (begun.error || !begin || typeof begin.error === "string") return;
    if (begin.action === "none" || begin.action === "wait") return;
    // Only through the connection the row was written on (never the person's current one).
    const lookupConn = await deps.resolve.forConnection(tenantId, begin.connection_id);
    const told: Told = lookupConn.kind === "ready" ? await perform(lookupConn.handle.provider, begin) : { answer: "no_access" };
    const recorded = await deps.service.rpc("calendar_event_record_service", {
      p_tenant_id: tenantId,
      p_row_id: rowId,
      p_token: token,
      p_op: begin.action,
      p_answer: told.answer,
      p_seen_starts_at: told.startsAt ?? null,
      p_seen_ends_at: told.endsAt ?? null,
      p_refused_reason: told.reason ?? null,
    });
    if (recorded.error || typeof (recorded.data as Json | null)?.error === "string") return;
    if (told.answer !== "present" && told.answer !== "absent") return;
  }
}

// ---------------------------------------------------------------- sync one visit

/** Ledger rows of a visit that may be on a calendar: the current one first, then the ones left behind (newest first). */
async function liveRows(service: SupabaseClient, tenantId: string, id: string): Promise<string[]> {
  const [visit, rows] = await Promise.all([
    service.from("appointments").select("current_event").eq("tenant_id", tenantId).eq("id", id).maybeSingle(),
    service.from("calendar_events").select("id, seq").eq("tenant_id", tenantId).eq("appointment_id", id).in("state", ["unknown", "exists"]).order("seq", { ascending: false }),
  ]);
  const current = str((visit.data as Json | null)?.current_event);
  const ids = ((rows.data ?? []) as Array<{ id: string }>).map((r) => r.id);
  return current && ids.includes(current) ? [current, ...ids.filter((r) => r !== current)] : ids;
}

/**
 * Takes up to `maxRows` steps on a visit's rows (re-reading the rows before each, because a step can open a new one:
 * an event that vanished is replaced under the next id) and returns the visit as the database now shows it. Without the
 * claim nothing is touched and the state is returned read only.
 */
export async function syncVisit(deps: Pick<Deps, "service" | "resolve">, tenantId: string, id: string, maxRows = 2): Promise<VisitResult> {
  await withClaim(deps, tenantId, id, async (token) => {
    const stepped = new Set<string>();
    for (let i = 0; i < maxRows; i += 1) {
      const next = (await liveRows(deps.service, tenantId, id)).find((r) => !stepped.has(r));
      if (!next) break;
      stepped.add(next);
      await stepRow(deps, tenantId, next, token);
    }
  });
  return visitState(deps, tenantId, id);
}

/** After a member's change the database already accepted: let the calendar follow, keeping what the screen needs for Undo. */
async function thenSync(deps: Deps, tenantId: string, id: string, result: VisitResult): Promise<VisitResult> {
  if (!result.ok || result.status === "held") return result;
  const synced = await syncVisit(deps, tenantId, id, 2);
  if (!synced.ok) return result;
  return result.previous ? { ...synced, previous: result.previous } : synced;
}

// ---------------------------------------------------------------- confirm (new visit)

/**
 * Confirms a held visit. With no calendar connected it is confirmed at once. With one, a ledger row is opened and the
 * engine writes the event; the visit becomes `confirmed` only when the database sees the event proven. The result
 * carries the actual status.
 */
export async function confirmVisit(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  const first = await deps.user.rpc("appointment_confirm", { p_tenant_id: tenantId, p_id: id });
  const data = first.data as Json | null;
  if (first.error || !data || data.needs_external !== true) return toVisitResult(first);
  const done = await withClaim(deps, tenantId, id, async (token): Promise<VisitResult | null> => {
    const begun = await deps.service.rpc("appointment_begin_external_service", { p_tenant_id: tenantId, p_id: id, p_token: token });
    const b = begun.data as Json | null;
    // The person's connection went away between Confirm and now: our calendar is the record after all.
    if (!begun.error && b && b.error === "no_calendar") return toVisitResult(await deps.user.rpc("appointment_confirm", { p_tenant_id: tenantId, p_id: id }));
    const rowId = str((b?.external as Json | undefined)?.row_id);
    if (begun.error || !b || typeof b.error === "string" || !rowId) return toVisitResult(begun);
    await stepRow(deps, tenantId, rowId, token);
    return null;
  });
  return done ?? visitState(deps, tenantId, id);
}

// ---------------------------------------------------------------- move, cancel, resolve, release, finish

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

/** Moves a visit. Final in our records at once; the calendar follows (and may still be catching up in the answer). */
export async function moveVisit(deps: Deps, input: MoveInput): Promise<VisitResult> {
  const moved = toVisitResult(
    await deps.user.rpc("appointment_move", {
      p_tenant_id: input.tenantId,
      p_id: input.id,
      p_starts_at: input.startsAt,
      p_staff_id: input.staffId ?? null,
      p_expected_starts_at: input.expectedStartsAt ?? null,
      p_expected_staff_id: input.expectedStaffId ?? null,
    }),
  );
  return thenSync(deps, input.tenantId, input.id, moved);
}

/** Cancels a visit. Always succeeds in our records; the event is then no longer wanted and is taken off the calendar. */
export async function cancelVisit(deps: Deps, tenantId: string, id: string, reason?: string | null): Promise<VisitResult> {
  const cancelled = toVisitResult(await deps.user.rpc("appointment_cancel", { p_tenant_id: tenantId, p_id: id, p_reason: reason ?? null }));
  return thenSync(deps, tenantId, id, cancelled);
}

/** Owner or manager: keep a visit that needs checking, or cancel it. The database decides; the calendar then follows. */
export async function resolveVisit(deps: Deps, tenantId: string, id: string, choice: "keep" | "cancel"): Promise<VisitResult> {
  return thenSync(deps, tenantId, id, toVisitResult(await deps.user.rpc("appointment_resolve", { p_tenant_id: tenantId, p_id: id, p_choice: choice })));
}

/** Owner or manager: "I dealt with it in Google Calendar". Releases a ledger row that needs a person; the row stays on record. */
export async function releaseEvent(deps: Pick<Deps, "user">, tenantId: string, rowId: string): Promise<VisitResult> {
  return toVisitResult(await deps.user.rpc("calendar_event_release", { p_tenant_id: tenantId, p_row_id: rowId }));
}

export async function finishVisit(
  deps: Pick<Deps, "user">,
  tenantId: string,
  id: string,
  outcome: "completed" | "no_show" | "confirmed",
): Promise<VisitResult> {
  return toVisitResult(await deps.user.rpc("appointment_finish", { p_tenant_id: tenantId, p_id: id, p_outcome: outcome }));
}
