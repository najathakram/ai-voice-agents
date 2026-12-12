import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Removes Google connect states that expired more than a day ago (service role only). Returns the count, nothing else. */
export async function purgeOAuthStates(service: SupabaseClient): Promise<{ purged: number }> {
  const { data, error } = await service.rpc("oauth_states_purge_service");
  if (error || typeof data !== "number") throw new Error("oauth_states_purge_failed");
  return { purged: data };
}
