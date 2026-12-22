import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isInService } from "@/modules/billing/service-state";
import { COPY_JOB_EVENT_TYPE } from "./recording-copy";

/** Q124: the delete waits out the settle window, so a delivery already under way has written what it was going to. */
const DELETE_DELAY_MS = 15 * 60_000;

/**
 * Q124: asks Phonic to delete its copy of a counted call, through the recording job's delete (Q88): its queue, retries and
 * alert. Ids only, one row per conversation. The job reads again what we hold before it deletes (recording-copy.ts).
 */
async function queuePhonicDelete(db: SupabaseClient, tenantId: string, conversationId: string): Promise<void> {
  const { error } = await db.from("webhook_inbox").upsert(
    {
      provider: "phonic",
      dedupe_key: `recording.unkept:${conversationId}`,
      event_type: COPY_JOB_EVENT_TYPE,
      lane: "job",
      max_attempts: 50,
      next_attempt_at: new Date(Date.now() + DELETE_DELAY_MS).toISOString(),
      payload: { tenant_id: tenantId, conversation_id: conversationId, forget: true },
    },
    { onConflict: "provider,dedupe_key", ignoreDuplicates: true },
  );
  if (error) throw new Error("held_call_delete_queue_failed");
}

/**
 * Q104: is this call one that arrived while its business was out of service? If so it is counted (once per conversation) and
 * the caller stores nothing else: no payload, transcript, audio, caller number, job or summary. Phonic is asked to delete
 * its copy (Q124). Used by call ingest (the webhook) and by reconciliation. A read that fails answers false (in service). A
 * count or a delete request that cannot be written throws, so the webhook is delivered again instead of the call being
 * stored or lost.
 */
export async function holdCallIfOutOfService(
  db: SupabaseClient,
  call: { conversationId: string; providerAgentId?: string | null; dialed?: string | null },
): Promise<boolean> {
  let tenantId: string;
  let counted = false;
  try {
    const held = await db.from("service_held_calls").select("tenant_id").eq("provider_conversation_id", call.conversationId).maybeSingle();
    if (held.data) {
      tenantId = held.data.tenant_id as string;
      counted = true;
    } else {
      // The analysis and transferred payloads name no agent: the number that was dialled does.
      const owner = call.providerAgentId
        ? await db.from("agents").select("tenant_id").eq("provider", "phonic").eq("provider_agent_id", call.providerAgentId).maybeSingle()
        : call.dialed
          ? await db.from("phone_numbers").select("tenant_id").eq("forwarding_did", call.dialed).maybeSingle()
          : null;
      if (owner?.error) throw new Error("owner_lookup_failed");
      if (!owner?.data) return false;
      tenantId = owner.data.tenant_id as string;
    }
  } catch {
    console.error("held_call_lookup_failed");
    return false;
  }
  if (!counted) {
    if (await isInService(db, tenantId)) return false;
    const { data, error } = await db.rpc("service_held_call_record_service", { p_tenant_id: tenantId, p_conversation_id: call.conversationId });
    if (error) throw new Error("held_call_record_failed");
    if (data !== true) return false;
  }
  await queuePhonicDelete(db, tenantId, call.conversationId);
  return true;
}
