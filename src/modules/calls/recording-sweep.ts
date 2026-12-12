import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { audioKey, supabaseCopyStore, type CopyStore } from "./recording-copy";

/** The phone service's link lasts one day; a recording still pending after this is not coming. */
export const SWEEP_AFTER_HOURS = 26;
/** Queue lease of the copy job (function maximum plus 30 s); a job that ran within one lease may still land. */
export const RECORDING_LEASE_SECONDS = 330;
/** The stored function caps a call at 200. */
const SWEEP_LIMIT = 200;

export interface SweepResult {
  checked: number;
  recovered: number;
  failed: number;
}

/**
 * Pending recordings older than 26 hours whose copy job is not live: if the object is in storage, mark the call
 * available through the stored function; otherwise mark it failed (reason expired). The sweep never deletes an
 * object, so a copy that lands later still moves failed back to available.
 */
export async function sweepStaleRecordings(
  db: SupabaseClient,
  store: CopyStore = supabaseCopyStore(db),
): Promise<SweepResult> {
  const { data, error } = await db.rpc("call_recording_sweep_candidates_service", {
    p_older_than_hours: SWEEP_AFTER_HOURS,
    p_lease_seconds: RECORDING_LEASE_SECONDS,
    p_limit: SWEEP_LIMIT,
  });
  if (error) throw new Error("recording_sweep_failed");

  const result: SweepResult = { checked: 0, recovered: 0, failed: 0 };
  for (const row of (data ?? []) as { tenant_id: string; call_id: string }[]) {
    result.checked += 1;
    const key = audioKey(row.tenant_id, row.call_id);
    let present: boolean;
    try {
      present = await store.exists(key);
    } catch {
      continue; // cannot tell: leave it pending, the next run looks again
    }
    if (present) {
      const { error: storedError } = await db.rpc("call_recording_stored_service", {
        p_tenant_id: row.tenant_id,
        p_call_id: row.call_id,
        p_key: key,
      });
      if (!storedError) result.recovered += 1;
    } else {
      const { error: failedError } = await db.rpc("call_recording_failed_service", {
        p_tenant_id: row.tenant_id,
        p_call_id: row.call_id,
        p_reason: "expired",
      });
      if (!failedError) result.failed += 1;
    }
  }
  return result;
}
