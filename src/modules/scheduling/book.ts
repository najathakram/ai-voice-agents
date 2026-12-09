import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type CalendarHandle,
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
 *  - the database function decides; this code never infers "booked". Every result carries the ACTUAL status;
 *  - no database transaction is open while a provider call runs (each RPC is its own short transaction);
 *  - a provider timeout is NOT a failure and NOT a success: look the event up by its deterministic id, retry at
 *    most once, and if that is still unclear the visit goes to `reconciliation_required` (it keeps blocking);
 *  - a definite provider refusal frees the slot (`failed`), a move is reverted;
 *  - cancel deletes the outside event first, so a visit is never "cancelled" while its calendar entry still stands.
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
  /** A move is still waiting for the outside calendar. */
  pending: boolean;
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
  if (answer.error) return { ok: false, code: answer.error.code === "42501" ? "forbidden" : answer.error.code === "22023" ? "invalid" : "failed" };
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
  return {
    ok: true,
    id: d.id,
    status,
    staffId: str(d.staff_id) ?? "",
    startsAt: ts(d.starts_at) ?? "",
    endsAt: ts(d.ends_at) ?? "",
    holdExpiresAt: ts(d.hold_expires_at) ?? null,
    pending: d.pending === true,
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

interface VisitFacts {
  id: string;
  tenantId: string;
  staffId: string;
  status: AppointmentStatus;
  startsAt: string;
  endsAt: string;
  siteAddress: string | null;
  externalCalendarId: string | null;
  externalEventId: string | null;
  pendingChange: { staff_id?: string; starts_at?: string; ends_at?: string } | null;
  summary: string;
  timeZone: string;
}

async function loadFacts(service: SupabaseClient, tenantId: string, id: string): Promise<VisitFacts | null> {
  const { data, error } = await service
    .from("appointments")
    .select(
      "id, tenant_id, staff_id, status, starts_at, ends_at, site_address, external_calendar_id, external_event_id, pending_change, appointment_types(name), contacts(name), tenants(timezone)",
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
    pendingChange: (row.pending_change as VisitFacts["pendingChange"]) ?? null,
    summary: contact?.name ? `${typeName}: ${contact.name}` : typeName,
    timeZone: tenant?.timezone ?? "UTC",
  };
}

/** The deterministic event id: the visit uuid without hyphens (hex digits are valid in Google's id alphabet). */
export const eventIdFor = (appointmentId: string): string => appointmentId.replaceAll("-", "");

function eventFor(f: VisitFacts): EventInput {
  return {
    id: eventIdFor(f.id),
    summary: f.summary,
    location: f.siteAddress,
    startsAt: f.startsAt,
    endsAt: f.endsAt,
    timeZone: f.timeZone,
  };
}

// ---------------------------------------------------------------- service transitions

const serviceCall = async (service: SupabaseClient, fn: string, args: Json): Promise<VisitResult> =>
  toVisitResult(await service.rpc(fn, args));

type FailCode = "provider_failed" | "auth_revoked" | "rate_limited" | "timeout" | "not_connected";

const failCodeOf = (kind: ProviderOutcome<unknown>["kind"]): FailCode =>
  kind === "auth_revoked" ? "auth_revoked" : kind === "rate_limited" ? "rate_limited" : "provider_failed";

async function markFailed(deps: Deps, tenantId: string, id: string, code: FailCode): Promise<VisitResult> {
  const r = await serviceCall(deps.service, "appointment_fail_service", { p_tenant_id: tenantId, p_id: id, p_code: code });
  // A refusal is a failure of the booking, whatever the database call itself answered.
  if (r.ok) return { ok: false, code: code === "not_connected" || code === "auth_revoked" ? "calendar_unavailable" : "calendar_failed", status: r.status, id };
  return r;
}

async function markReconcile(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  const r = await serviceCall(deps.service, "appointment_reconcile_service", { p_tenant_id: tenantId, p_id: id });
  if (r.ok) return { ok: false, code: "calendar_unavailable", status: r.status, id };
  return r;
}

// ---------------------------------------------------------------- one calendar write, with the timeout rule

type Step = { done: true; snapshot: EventSnapshot } | { done: false; outcome: ProviderOutcome<never> | { kind: "unresolved" } };

function matches(snapshot: EventSnapshot, startsAt: string, endsAt: string): boolean {
  return sameInstant(snapshot.startsAt, startsAt) && sameInstant(snapshot.endsAt, endsAt);
}

/**
 * Makes the event exist with these times. `existing` says whether we believe the event is already there (patch)
 * or not (create). After a timeout the event is looked up by its id BEFORE anything is retried, and a retry
 * happens at most once.
 */
async function ensureEvent(handle: CalendarHandle, f: VisitFacts, existing: boolean): Promise<Step> {
  const { provider, calendarId } = handle;
  const eventId = eventIdFor(f.id);
  const write = (asPatch: boolean): Promise<ProviderOutcome<EventSnapshot>> =>
    asPatch
      ? provider.patchEvent(calendarId, eventId, { startsAt: f.startsAt, endsAt: f.endsAt, timeZone: f.timeZone })
      : provider.createEvent(calendarId, eventFor(f));

  let asPatch = existing;
  let out = await write(asPatch);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (out.kind === "ok") return { done: true, snapshot: out.value };
    if (out.kind === "duplicate") {
      // An event with our id is already there (an earlier try landed). Make sure it has the right times.
      const found = await provider.getEvent(calendarId, eventId);
      if (found.kind === "ok" && matches(found.value, f.startsAt, f.endsAt)) return { done: true, snapshot: found.value };
      asPatch = true;
      out = await write(true);
      continue;
    }
    if (out.kind === "not_found" && asPatch) {
      // The event we meant to change is gone: put it back.
      asPatch = false;
      out = await write(false);
      continue;
    }
    if (out.kind === "timeout") {
      // Look before any retry. The write may well have landed.
      const found = await provider.getEvent(calendarId, eventId);
      if (found.kind === "ok" && matches(found.value, f.startsAt, f.endsAt)) return { done: true, snapshot: found.value };
      if (found.kind === "ok") {
        asPatch = true; // there, but with other times
      } else if (found.kind === "not_found") {
        asPatch = false;
      } else {
        return { done: false, outcome: { kind: "unresolved" } };
      }
      if (attempt === 1) return { done: false, outcome: { kind: "unresolved" } };
      out = await write(asPatch);
      continue;
    }
    return { done: false, outcome: out as ProviderOutcome<never> };
  }
  return { done: false, outcome: { kind: "unresolved" } };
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
  const begun = await deps.service.rpc("appointment_begin_external_service", { p_tenant_id: tenantId, p_id: id });
  const b = begun.data as Json | null;
  if (begun.error || !b || typeof b.error === "string") return toVisitResult(begun);
  // `replayed` on a begin means another worker already started it; settle the same way (all steps are idempotent).
  return settleNew(deps, tenantId, id);
}

/** Writes the event of a pending_external visit and records the outcome. Safe to run twice. */
export async function settleNew(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  const facts = await loadFacts(deps.service, tenantId, id);
  if (!facts) return { ok: false, code: "not_found" };
  if (facts.status !== "pending_external") {
    return serviceCall(deps.service, "appointment_confirm_service", {
      p_tenant_id: tenantId,
      p_id: id,
      p_calendar_id: facts.externalCalendarId ?? "none",
      p_event_id: facts.externalEventId ?? eventIdFor(id),
    });
  }
  const handle = await deps.resolve(tenantId, facts.staffId);
  if (!handle) return markFailed(deps, tenantId, id, "not_connected");

  const step = await ensureEvent(handle, facts, false);
  if (step.done) {
    return serviceCall(deps.service, "appointment_confirm_service", {
      p_tenant_id: tenantId,
      p_id: id,
      p_calendar_id: handle.calendarId,
      p_event_id: step.snapshot.eventId || eventIdFor(id),
    });
  }
  if (step.outcome.kind === "unresolved" || step.outcome.kind === "timeout") return markReconcile(deps, tenantId, id);
  return markFailed(deps, tenantId, id, failCodeOf(step.outcome.kind));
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
  const settled = await settleChange(deps, input.tenantId, input.id);
  // Keep `previous` so the screen can offer Undo even though the settle call has its own answer.
  return settled.ok && result.previous ? { ...settled, previous: result.previous } : settled;
}

/**
 * Brings the outside calendar in line with a visit that has a waiting move, then applies or undoes the move.
 * State-based (it re-reads the visit), so the request path and the background job can both run it, twice if need be.
 */
export async function settleChange(deps: Deps, tenantId: string, id: string): Promise<VisitResult> {
  const facts = await loadFacts(deps.service, tenantId, id);
  if (!facts) return { ok: false, code: "not_found" };
  if (facts.status !== "confirmed" || !facts.pendingChange) {
    return serviceCall(deps.service, "appointment_apply_change_service", { p_tenant_id: tenantId, p_id: id });
  }
  const oldStaff = facts.pendingChange.staff_id ?? facts.staffId;
  const hadEvent = facts.externalEventId !== null && facts.externalCalendarId !== null;
  const newHandle = await deps.resolve(tenantId, facts.staffId);

  // 1. The new person's calendar must hold the event at the new time.
  if (newHandle) {
    const sameCalendar = hadEvent && facts.externalCalendarId === newHandle.calendarId;
    const step = await ensureEvent(newHandle, facts, sameCalendar);
    if (!step.done) {
      if (step.outcome.kind === "unresolved" || step.outcome.kind === "timeout") return markReconcile(deps, tenantId, id);
      return revert(deps, tenantId, id, step.outcome.kind);
    }
  }

  // 2. If the event sat on another calendar (other person, or the new person has none), take it off there.
  const leavesOld = hadEvent && (!newHandle || facts.externalCalendarId !== newHandle.calendarId);
  if (leavesOld) {
    const oldHandle = oldStaff === facts.staffId ? newHandle : await deps.resolve(tenantId, oldStaff);
    if (!oldHandle || oldHandle.calendarId !== facts.externalCalendarId) return markReconcile(deps, tenantId, id);
    const gone = await removeEvent(oldHandle, eventIdFor(id));
    if (!gone) return markReconcile(deps, tenantId, id);
  }

  return serviceCall(deps.service, "appointment_apply_change_service", { p_tenant_id: tenantId, p_id: id });
}

async function revert(deps: Deps, tenantId: string, id: string, kind: ProviderOutcome<unknown>["kind"]): Promise<VisitResult> {
  const r = await serviceCall(deps.service, "appointment_revert_change_service", { p_tenant_id: tenantId, p_id: id });
  if (r.ok && r.status === "confirmed") {
    return { ok: false, code: kind === "auth_revoked" ? "calendar_unavailable" : "calendar_failed", status: "confirmed", id };
  }
  // Old slot taken meanwhile: the visit keeps the new time and needs checking.
  if (r.ok) return { ok: false, code: "calendar_unavailable", status: r.status, id };
  return r;
}

/** Deletes an event; "already gone" is success. After a timeout it looks the event up before deciding. */
async function removeEvent(handle: CalendarHandle, eventId: string): Promise<boolean> {
  const { provider, calendarId } = handle;
  const out = await provider.deleteEvent(calendarId, eventId);
  if (out.kind === "ok" || out.kind === "not_found") return true;
  if (out.kind === "timeout") {
    const found = await provider.getEvent(calendarId, eventId);
    if (found.kind === "not_found") return true;
    if (found.kind === "ok") {
      const again = await provider.deleteEvent(calendarId, eventId);
      return again.kind === "ok" || again.kind === "not_found";
    }
  }
  return false;
}

// ---------------------------------------------------------------- cancel

/**
 * Cancels a visit. A visit with an outside event loses the event first; if that cannot be done the visit stays
 * as it is and the caller is told, so no cancelled visit keeps an entry on someone's calendar.
 */
export async function cancelVisit(deps: Deps, tenantId: string, id: string, reason?: string | null): Promise<VisitResult> {
  const facts = await loadFacts(deps.service, tenantId, id);
  // The member's own client decides who may see or cancel it; an unknown or foreign id answers not_found below.
  if (facts && facts.status === "confirmed" && !facts.pendingChange && facts.externalEventId && facts.externalCalendarId) {
    const visible = await deps.user.from("appointments").select("id").eq("tenant_id", tenantId).eq("id", id).maybeSingle();
    if (!visible.data) return { ok: false, code: "not_found" };
    const handle = await deps.resolve(tenantId, facts.staffId);
    if (!handle || handle.calendarId !== facts.externalCalendarId) return { ok: false, code: "calendar_unavailable", status: facts.status, id };
    if (!(await removeEvent(handle, facts.externalEventId))) return { ok: false, code: "calendar_unavailable", status: facts.status, id };
  }
  return toVisitResult(await deps.user.rpc("appointment_cancel", { p_tenant_id: tenantId, p_id: id, p_reason: reason ?? null }));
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
