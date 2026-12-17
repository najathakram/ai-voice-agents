import { z } from "zod";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";
import type { HistoryEntry, PauseState, RoutingRow, ScheduledPause } from "./types";

/** Parsing what the database answers (Zod, as the other modules do: there is no generated types file). */

const Next = z.object({
  id: z.string(),
  first_day: z.string(),
  last_day: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  timezone: z.string(),
});

const StateAnswer = z.object({
  paused: z.boolean(),
  kind: z.enum(["manual", "scheduled"]).nullable(),
  until: z.string().nullable(),
  pause_id: z.string().nullable(),
  since: z.string().nullable(),
  voicemail_number: z.string().nullable(),
  timezone: z.string(),
  next: Next.nullable(),
});

/** Null for `{error:'not_found'}` or anything unexpected: the screen shows "could not be loaded", never a guess. */
export function parsePauseState(data: unknown): PauseState | null {
  const a = StateAnswer.safeParse(data);
  if (!a.success) return null;
  const v = a.data;
  return {
    paused: v.paused,
    kind: v.kind,
    until: v.until,
    pauseId: v.pause_id,
    since: v.since,
    voicemailNumber: v.voicemail_number,
    timezone: v.timezone,
    next: v.next
      ? { id: v.next.id, firstDay: v.next.first_day, lastDay: v.next.last_day, startsAt: v.next.starts_at, endsAt: v.next.ends_at, timezone: v.next.timezone }
      : null,
  };
}

const RoutingRowSchema = z.object({
  adapter_status: z.enum(["not_connected", "observed", "unknown"]),
  observed_paused: z.boolean().nullable(),
  observed_forward_to: z.string().nullable(),
  observed_at: z.string().nullable(),
  last_apply_at: z.string().nullable(),
  last_error_code: z.string().nullable(),
  attempts: z.number(),
  mismatch_since: z.string().nullable(),
});

export function parseRoutingRow(data: unknown): RoutingRow | null {
  const a = RoutingRowSchema.safeParse(data);
  if (!a.success) return null;
  const v = a.data;
  return {
    adapterStatus: v.adapter_status,
    observedPaused: v.observed_paused,
    observedForwardTo: v.observed_forward_to,
    observedAt: v.observed_at,
    lastApplyAt: v.last_apply_at,
    lastErrorCode: v.last_error_code,
    attempts: v.attempts,
    mismatchSince: v.mismatch_since,
  };
}

const ScheduledRow = z.object({ id: z.string(), first_day: z.string(), last_day: z.string(), timezone: z.string() });

export function parseScheduledRows(data: unknown): ScheduledPause[] {
  const a = z.array(ScheduledRow).safeParse(data);
  if (!a.success) return [];
  return a.data.map((r) => ({ id: r.id, firstDay: r.first_day, lastDay: r.last_day, timezone: r.timezone }));
}

const HistoryRow = z.object({
  id: z.number(),
  at: z.string(),
  action: z.string(),
  actor_kind: z.string(),
  actor_email: z.string().nullable(),
  first_day: z.string().nullable(),
  last_day: z.string().nullable(),
});

export function parseHistory(data: unknown): HistoryEntry[] {
  const a = z.array(HistoryRow).safeParse(data);
  if (!a.success) return [];
  return a.data.map((r) => ({
    id: r.id,
    at: r.at,
    action: r.action,
    actorKind: r.actor_kind,
    actorEmail: r.actor_email,
    firstDay: r.first_day,
    lastDay: r.last_day,
  }));
}

// ---------------------------------------------------------------- results of the change functions

export type PauseFailCode =
  | "forbidden"
  | "stale_tenant"
  | "needs_voicemail_number"
  | "invalid"
  | "too_long"
  | "too_many"
  | "overlaps"
  | "expired"
  | "in_progress"
  | "failed";

export type PauseResult<T> = ({ ok: true } & T) | { ok: false; code: PauseFailCode; field?: "first_day" | "last_day" };

const Failure = z.object({
  error: z.enum(["not_found", "needs_voicemail_number", "invalid", "too_long", "too_many", "overlaps", "expired", "in_progress"]),
  field: z.enum(["first_day", "last_day"]).optional(),
});

function failure(data: unknown): { ok: false; code: PauseFailCode; field?: "first_day" | "last_day" } | null {
  const f = Failure.safeParse(data);
  if (!f.success) return null;
  const e = f.data.error;
  return { ok: false, code: e === "not_found" ? "forbidden" : e, ...(f.data.field ? { field: f.data.field } : {}) };
}

export function parsePauseNow(data: unknown): PauseResult<{ id: string; already: boolean }> {
  const a = z.object({ ok: z.literal(true), id: z.string(), already: z.boolean() }).safeParse(data);
  if (a.success) return { ok: true, id: a.data.id, already: a.data.already };
  return failure(data) ?? { ok: false, code: "failed" };
}

export function parseIds(data: unknown): PauseResult<{ ids: string[] }> {
  const a = z.object({ ok: z.literal(true), ids: z.array(z.string()) }).safeParse(data);
  if (a.success) return { ok: true, ids: a.data.ids };
  return failure(data) ?? { ok: false, code: "failed" };
}

export function parseScheduled(data: unknown): PauseResult<{ id: string }> {
  const a = z.object({ ok: z.literal(true), id: z.string() }).safeParse(data);
  if (a.success) return { ok: true, id: a.data.id };
  return failure(data) ?? { ok: false, code: "failed" };
}

export function parseOk(data: unknown): PauseResult<object> {
  const a = z.object({ ok: z.literal(true) }).safeParse(data);
  if (a.success) return { ok: true };
  return failure(data) ?? { ok: false, code: "failed" };
}

/** Plain words for a change that did not happen. Never a raw error. */
export function pauseMessage(code: PauseFailCode): string {
  switch (code) {
    case "stale_tenant":
      return STALE_TENANT_TEXT;
    case "forbidden":
      return "Only an owner or a manager can pause the receptionist.";
    case "needs_voicemail_number":
      return "Add a voicemail number in Business settings first, so calls have somewhere to go.";
    case "invalid":
      return "Check the days and try again.";
    case "too_long":
      return "A pause can last up to 60 days.";
    case "too_many":
      return "You can have up to 12 scheduled pauses. Cancel one to add another.";
    case "overlaps":
      return "Another scheduled pause already covers some of those days.";
    case "expired":
      return "It is too late to undo that. Pause again from this screen.";
    case "in_progress":
      return "That pause has already started. Turn the receptionist back on to end it.";
    default:
      return "That did not work. Try again.";
  }
}
