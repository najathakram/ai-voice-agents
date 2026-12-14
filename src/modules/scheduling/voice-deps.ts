import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { getConfig } from "@/server/config";
import { googleResolver } from "./resolver";
import type { VoiceDeps } from "./voice";

/** Reads before a write wait at most this long per provider call: a caller is on the line (ADR-q45, section 5). */
export const VOICE_READ_BUDGET_MS = 2000;

/** The real dependencies of the two booking routes: the service client, a short-budget resolver for reads, the engine's own for the write. */
export async function voiceDepsFor(service: SupabaseClient): Promise<VoiceDeps> {
  const config = googleConfigFrom(await getConfig());
  return { service, read: googleResolver(service, config, { budgetMs: VOICE_READ_BUDGET_MS }), write: googleResolver(service, config) };
}
