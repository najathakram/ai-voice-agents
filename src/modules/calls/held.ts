import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isInService } from "@/modules/billing/service-state";

/**
 * Q104: is this call one that arrived while its business was out of service? If so it is counted (once per conversation) and
 * the caller stores nothing else: no payload, transcript, audio, caller number, job or summary. Used by call ingest (the
 * webhook) and by reconciliation. A read that fails answers false (in service). A count that cannot be written throws, so the
 * webhook is delivered again instead of the call being stored or lost.
 */
export async function holdCallIfOutOfService(
  db: SupabaseClient,
  call: { conversationId: string; providerAgentId?: string | null; dialed?: string | null },
): Promise<boolean> {
  let tenantId: string;
  try {
    const held = await db.from("service_held_calls").select("tenant_id").eq("provider_conversation_id", call.conversationId).maybeSingle();
    if (held.data) return true;
    // The analysis and transferred payloads name no agent: the number that was dialled does.
    const owner = call.providerAgentId
      ? await db.from("agents").select("tenant_id").eq("provider", "phonic").eq("provider_agent_id", call.providerAgentId).maybeSingle()
      : call.dialed
        ? await db.from("phone_numbers").select("tenant_id").eq("forwarding_did", call.dialed).maybeSingle()
        : null;
    if (owner?.error) throw new Error("owner_lookup_failed");
    if (!owner?.data) return false;
    tenantId = owner.data.tenant_id as string;
  } catch {
    console.error("held_call_lookup_failed");
    return false;
  }
  if (await isInService(db, tenantId)) return false;
  const { data, error } = await db.rpc("service_held_call_record_service", { p_tenant_id: tenantId, p_conversation_id: call.conversationId });
  if (error) throw new Error("held_call_record_failed");
  return data === true;
}
