import "server-only";
import { createClient } from "@/lib/supabase/server";
import { parsePilotAnswer, type PilotAnswer } from "@/modules/platform/pilot";

/**
 * One business's pilot review for a week (Monday, in its time zone), or null for the last full week. Runs on the admin's own
 * client: the database function is the gate (`private.is_platform_admin()`) and records the visit. Nothing is logged here.
 */
export async function loadPilotReview(tenantId: string, weekStart: string | null): Promise<PilotAnswer> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_pilot_review", { p_tenant_id: tenantId, p_week_start: weekStart });
  if (error) return { ok: false, code: "failed" };
  return parsePilotAnswer(data);
}
