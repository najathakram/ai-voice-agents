import type { VisitFail, VisitOk, VisitResult } from "./book";
import { isScheduleError, type ScheduleError } from "./types";

/**
 * Result shapes for the scheduling server actions. Never a raw database or provider error: only a code from
 * SCHEDULE_ERRORS (see types.ts). A visit action answers with the visit's ACTUAL status; the screen must show
 * that status and never assume "booked".
 */

export type VisitActionResult = VisitResult;
export type { VisitFail, VisitOk };

export type SettingsActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; code: ScheduleError };

/** One settings function answer: `{error}` or an object (which may carry ids or a `previous` value for Undo). */
export function settingsResult(answer: { data: unknown; error: { code?: string | null } | null }): SettingsActionResult<{ data: Record<string, unknown> }> {
  if (answer.error) return { ok: false, code: answer.error.code === "42501" ? "forbidden" : answer.error.code === "22023" ? "invalid" : "failed" };
  const d = answer.data as Record<string, unknown> | null;
  if (!d || typeof d !== "object") return { ok: false, code: "failed" };
  if (typeof d.error === "string") return { ok: false, code: isScheduleError(d.error) ? d.error : "failed" };
  return { ok: true, data: d };
}
