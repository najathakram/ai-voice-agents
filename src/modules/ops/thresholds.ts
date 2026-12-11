/**
 * Ops status numbers and shipped wording, in one place. The rules themselves run in SQL
 * (supabase/migrations/20261212030300_ops_status.sql, ops_status_refresh_service) and are tested there (pgTAP 022);
 * these constants document them, so change both together.
 */

/** Oldest due live-event row older than this many seconds is a bad evaluation (5 minutes). */
export const OLDEST_DUE_BAD_SECONDS = 300;
/** Ingest lag P95 above this many seconds is a bad evaluation (3 minutes) ... */
export const LAG_P95_BAD_SECONDS = 180;
/** ... measured over this window ... */
export const LAG_WINDOW_MINUTES = 30;
/** ... and only with at least this many samples. */
export const LAG_MIN_SAMPLES = 5;
/** A tenant is also bad while a live-event row of theirs has been dead for less than this many hours. */
export const DEAD_ROW_WINDOW_HOURS = 24;
/** Delayed after this many bad evaluations in a row. */
export const BAD_EVALUATIONS_TO_DELAY = 2;
/** Cleared after this many good evaluations in a row. */
export const GOOD_EVALUATIONS_TO_CLEAR = 2;
/** Processed inbox rows older than this many days are purged. */
export const INBOX_RETENTION_DAYS = 30;
/** A call without a full snapshot older than this many minutes shows "Details still coming". */
export const DETAILS_STILL_COMING_MINUTES = 60;
/** The provider audio link lasts one day: staff are warned when a recording job waits longer than this (seconds). */
export const RECORDING_JOB_WARN_SECONDS = 3600;

/** A call that never got its full details and is older than an hour. Younger calls are still in the normal window. */
export function detailsStillComing(call: { hasFullSnapshot: boolean; sortAt: string }, now: number): boolean {
  if (call.hasFullSnapshot) return false;
  const at = Date.parse(call.sortAt);
  if (Number.isNaN(at)) return false;
  return now - at >= DETAILS_STILL_COMING_MINUTES * 60_000;
}

/** Tenant wording: true whatever the cause, promises nothing about when it clears. No dashes. */
export const DELAYED_NOTE_TEXT = "New calls are taking longer than usual to show here.";
export const DETAILS_STILL_COMING_TEXT = "Details still coming";
