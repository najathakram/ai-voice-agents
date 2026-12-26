import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createBillingNotifier } from "@/modules/billing/notifier";
import { isInService } from "@/modules/billing/service-state";
import { HOLDING_GREETING } from "@/modules/receptionist/holding-lines";
import { COPY_JOB_EVENT_TYPE } from "./recording-copy";
import type { RefusalSource } from "./refusal-words";

/** Q124: the delete waits out the settle window, so a delivery already under way has written what it was going to. */
const DELETE_DELAY_MS = 15 * 60_000;
/** Q178: after a partial reading the repair pass looks again (a call over an hour old) for safety words, so the delete waits for it. */
const PARTIAL_DELETE_DELAY_MS = 2 * 60 * 60_000;

/**
 * Asks Phonic to delete its copy of a call, through the recording job's delete (Q88): its queue, retries and alert. Ids only,
 * one row per conversation. Two callers hold no row, so the job reads again what we hold before it deletes (recording-copy.ts):
 * a counted call (Q124), and a refused call the owner deleted before it was stored (Q135), which carries `refused`, as nothing
 * we keep will say so later. The third names its row in `call` (Q137, a holding-line call in service): deleted without that
 * check, under the key a refusal uses (trigger calls_forget_refused), so the two ask once.
 */
export async function queuePhonicDelete(db: SupabaseClient, tenantId: string, conversationId: string, refused?: RefusalSource, call?: { id: string; full: boolean }): Promise<void> {
  const { error } = await db.from("webhook_inbox").upsert(
    {
      provider: "phonic",
      dedupe_key: `recording.${call ? "forget" : "unkept"}:${conversationId}`,
      event_type: COPY_JOB_EVENT_TYPE,
      lane: "job",
      max_attempts: 50,
      next_attempt_at: new Date(Date.now() + (call?.full === false ? PARTIAL_DELETE_DELAY_MS : DELETE_DELAY_MS)).toISOString(),
      payload: { tenant_id: tenantId, conversation_id: conversationId, forget: true, ...(refused ? { refused } : {}), ...(call ? { call_id: call.id } : {}) },
    },
    { onConflict: "provider,dedupe_key", ignoreDuplicates: true },
  );
  if (error) throw new Error("provider_delete_queue_failed");
}

/**
 * Q135: the staff mail for a dead row with a business names no conversation, so a refusal reaches them here: the alert of a refusal
 * that may not be saved, one per conversation. Never throws. Ids only.
 */
export async function tellRefusal(db: SupabaseClient, tenantId: string, conversationId: string): Promise<void> {
  const result = await createBillingNotifier(db).notify({
    kind: "recording_refusal_not_saved",
    tenantId,
    subjectId: null,
    dedupeKey: `recording_refusal_not_saved:${tenantId}:${conversationId}`.slice(0, 200),
  });
  if (result === "not_stored") console.error("recording_refusal_alert_failed", tenantId, conversationId);
}

/**
 * Q104: is this a holding-line call of a business that is out of service? If so it is counted (once per conversation) and
 * the caller stores nothing else: no payload, transcript, audio, caller number, job or summary. Phonic is asked to delete
 * its copy (Q124). Used by call ingest (the webhook) and by reconciliation.
 *
 * A holding-line call is one Phonic says was answered with HOLDING_GREETING (`welcome_message`), whenever it arrives. Every
 * other call, also one without the field (analysis and transferred events have none), is stored as usual: a call the
 * receptionist answered before the lapse is never lost here. A read that fails answers false. A count or a delete request
 * that cannot be written throws, so the webhook is delivered again instead of the call being stored or lost.
 */
export async function holdCallIfOutOfService(
  db: SupabaseClient,
  call: { conversationId: string; providerAgentId?: string | null; dialed?: string | null; greeting?: unknown },
): Promise<boolean> {
  const holdingLine = call.greeting === HOLDING_GREETING;
  let tenantId: string;
  let counted = false;
  try {
    const held = await db.from("service_held_calls").select("tenant_id").eq("provider_conversation_id", call.conversationId).maybeSingle();
    if (held.data) {
      tenantId = held.data.tenant_id as string;
      counted = true;
    } else {
      if (!holdingLine) return false;
      // A payload that names no agent: the number that was dialled does.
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
  // A counted call is dropped whatever the event says, but only the holding line's own greeting asks for the delete.
  if (holdingLine) await queuePhonicDelete(db, tenantId, call.conversationId);
  return true;
}
