import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export const USAGE_SIGNAL_RETENTION_DAYS = 180;

/** Deletes usage signals older than the retention window (service role only). Returns the count, nothing else. */
export async function purgeUsageSignals(service: SupabaseClient, days = USAGE_SIGNAL_RETENTION_DAYS): Promise<{ purged: number }> {
  const { data, error } = await service.rpc("purge_usage_signals", { p_older_than_days: days });
  if (error || typeof data !== "number") throw new Error("usage_signals_purge_failed");
  return { purged: data };
}
