import type { SupabaseClient } from "@supabase/supabase-js";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import type { CalendarResolver } from "./provider";
import { deleteOldGeneration, eventIdFor, syncVisit } from "./sync";
import { type AppointmentStatus, APPOINTMENT_STATUSES, type CalendarState, isScheduleError, type ScheduleError } from "./types";

/**
 * The booking engine. The visit's row is the truth. A request changes the row in one database function (hold, confirm,
 * move, cancel, resolve, finish); this file then lets the outside calendar follow through the sync (sync.ts), once, with
 * an 8 second budget per call, and reports the visit as the database now shows it. A visit is confirmed by the calendar
 * only inside `calendar_sync_record_service`, never here. No framework imports, so the integration tests drive it with
 * the fake calendar.
 *
 * Rules this file exists to keep (each has a test that fails without it):
 *  - "booked" and "moved" are said only after the calendar write is recorded; until then the answer is pending (the
 *    caller hears the honest words in status.ts), and the job finishes the write within minutes;
 *  - cancel always succeeds in our records; the event is removed inline if Google answers, and by the pass if not;
 *  - an inline call is skipped while the connection is in backoff (no provider call at all);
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
  /** The event generation the visit is on (the database owns it). */
  gen?: number;
  /** For a move: where the visit was, so the screen can offer Undo (L-016); the generation and connection are for the clean-up of an old event. */
  previous?: { startsAt: string; staffId: string; gen?: number; connectionId?: string | null };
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
      code: isScheduleError(d.error) ? d.error : "failed",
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
    ...(typeof d.gen === "number" ? { gen: d.gen } : {}),
    ...(previous && ts(previous.starts_at) && str(previous.staff_id)
      ? {
          previous: {
            startsAt: ts(previous.starts_at)!,
            staffId: str(previous.staff_id)!,
            ...(typeof previous.gen === "number" ? { gen: previous.gen } : {}),
            ...(previous.connection_id === null || typeof previous.connection_id === "string" ? { connectionId: previous.connection_id as string | null } : {}),
          },
        }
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

export interface VoiceHoldInput {
  tenantId: string;
  conversationId: string;
  staffId: string;
  appointmentTypeId: string;
  startsAt: string;
  leadId?: string | null;
  siteAddress?: string | null;
  notes?: string | null;
  idempotencyKey: string;
}

/** A voice hold also refuses with `already_booked` (one live visit per call), which is not a screen error code. */
export type VoiceHoldResult = VisitResult | { ok: false; code: "already_booked" };

/** The receptionist's hold (service role; lead time enforced; the visit is tied to its conversation). Nothing is written to any outside calendar. */
export async function holdVoiceVisit(deps: Pick<Deps, "service">, input: VoiceHoldInput): Promise<VoiceHoldResult> {
  const answer = await deps.service.rpc(SERVICE_RPC.appointmentHoldVoice, {
    p_tenant_id: input.tenantId,
    p_conversation_id: input.conversationId,
    p_staff_id: input.staffId,
    p_appointment_type_id: input.appointmentTypeId,
    p_starts_at: input.startsAt,
    p_lead_id: input.leadId ?? null,
    p_site_address: input.siteAddress ?? null,
    p_notes: input.notes ?? null,
    p_idempotency_key: input.idempotencyKey,
  });
  if ((answer.data as Json | null)?.error === "already_booked") return { ok: false, code: "already_booked" };
  return toVisitResult(answer);
}

/** The event id of a visit's generation (the planner's single definition, kept exported here for the tests). */
export { eventIdFor };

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

/** The visit as the database now shows it, whatever its status (a change the database accepted is final). */
async function stateOf(deps: Pick<Deps, "service">, tenantId: string, id: string): Promise<VisitResult> {
  return toVisitResult(await deps.service.rpc("appointment_state_service", { p_tenant_id: tenantId, p_id: id }));
}

/**
 * After a member's change the database already accepted: let the calendar follow (one inline try, skipped while the
 * connection is in backoff), keeping what the screen needs for Undo. A failure here never undoes the change.
 */
async function thenSync(deps: Deps, tenantId: string, id: string, result: VisitResult): Promise<VisitResult> {
  if (!result.ok || result.status === "held") return result;
  await syncVisit(deps, tenantId, id, { inline: true }).catch(() => undefined);
  const now = await stateOf(deps, tenantId, id);
  if (!now.ok) return result;
  // An event of an earlier generation is removed only after the current one is recorded as synced.
  if (result.previous?.connectionId && result.previous.gen !== undefined && now.calendar === "synced" && now.gen !== undefined && now.gen > result.previous.gen) {
    await deleteOldGeneration(deps, tenantId, result.previous.connectionId, id, result.previous.gen).catch(() => false);
  }
  return result.previous ? { ...now, previous: result.previous } : now;
}

// ---------------------------------------------------------------- confirm (new visit)

/** What follows a confirm the database accepted: with a calendar the visit waits, the engine writes the event once, and the answer is the visit's real state. */
async function thenWriteEvent(
  deps: Pick<Deps, "service" | "resolve">,
  tenantId: string,
  id: string,
  first: { data: unknown; error: { code?: string | null } | null },
): Promise<VisitResult> {
  const data = first.data as Json | null;
  if (first.error || !data || data.needs_external !== true) return toVisitResult(first);
  await syncVisit(deps, tenantId, id, { inline: true }).catch(() => undefined);
  return visitState(deps, tenantId, id);
}

/**
 * Confirms a held visit. With no calendar connected it is confirmed at once. With one, the visit waits (`pending_external`)
 * while the event is written; it becomes `confirmed` only when the database records the event (the one function that
 * does so). The answer is a success only then; otherwise it says the booking is waiting.
 */
export async function confirmVisit(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  return thenWriteEvent(deps, tenantId, id, await deps.user.rpc("appointment_confirm", { p_tenant_id: tenantId, p_id: id }));
}

/** The same for the receptionist: no member's session; only a visit this conversation made (anything else is `not_found`). */
export async function confirmVoiceVisit(deps: Pick<Deps, "service" | "resolve">, tenantId: string, conversationId: string, id: string): Promise<VisitResult> {
  return thenWriteEvent(
    deps,
    tenantId,
    id,
    await deps.service.rpc(SERVICE_RPC.appointmentConfirmVoice, { p_tenant_id: tenantId, p_conversation_id: conversationId, p_id: id }),
  );
}

// ---------------------------------------------------------------- move, cancel, resolve, card, finish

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

/** Owner or manager: keep a visit that needs checking (not on Google), or cancel it. The database decides; the calendar then follows. */
export async function resolveVisit(deps: Deps, tenantId: string, id: string, choice: "keep" | "cancel"): Promise<VisitResult> {
  return thenSync(deps, tenantId, id, toVisitResult(await deps.user.rpc("appointment_resolve", { p_tenant_id: tenantId, p_id: id, p_choice: choice })));
}

/**
 * Owner or manager answers a calendar card: `put_back` (the row is right; Google is corrected, or a deleted event is
 * written under the next generation), `keep` (Keep, not on Google) or `cancel`. One answer clears every ask on the visit.
 */
export async function answerCard(deps: Deps, tenantId: string, id: string, action: "put_back" | "keep" | "cancel"): Promise<VisitResult> {
  return thenSync(deps, tenantId, id, toVisitResult(await deps.user.rpc("calendar_sync_problem_resolve", { p_tenant_id: tenantId, p_id: id, p_action: action })));
}

export async function finishVisit(
  deps: Pick<Deps, "user">,
  tenantId: string,
  id: string,
  outcome: "completed" | "no_show" | "confirmed",
): Promise<VisitResult> {
  return toVisitResult(await deps.user.rpc("appointment_finish", { p_tenant_id: tenantId, p_id: id, p_outcome: outcome }));
}
