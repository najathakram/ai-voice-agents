import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePhonicEvent } from "@/integrations/phonic/normalize";
import { PhonicWebhookPayload } from "@/integrations/phonic/webhook-schema";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { createServiceClient } from "@/server/supabase-admin";
import type { NormalizedCallEvent } from "./types";

interface InboxRow {
  id: number;
  provider: string;
  event_type: string;
  payload: unknown;
}

export interface BatchResult {
  claimed: number;
  processed: number;
  retried: number;
  dead: number;
}

class PermanentError extends Error {}

/** Resolves the tenant from the verified provider agent mapping (never from caller data). */
async function resolveAgent(db: SupabaseClient, ev: NormalizedCallEvent) {
  if (!ev.providerAgentId) throw new PermanentError("event_without_agent");
  const { data, error } = await db
    .from("agents")
    .select("id, tenant_id, provider_project_id")
    .eq("provider", "phonic")
    .eq("provider_agent_id", ev.providerAgentId)
    .maybeSingle();
  if (error) throw new Error("agent_lookup_failed");
  if (!data) throw new PermanentError("unmapped_agent");
  if (ev.providerProjectId && data.provider_project_id !== ev.providerProjectId) {
    throw new PermanentError("project_mismatch");
  }
  return { agentId: data.id as string, tenantId: data.tenant_id as string };
}

async function applyEvent(db: SupabaseClient, row: InboxRow): Promise<string> {
  if (row.provider !== "phonic") throw new PermanentError("unsupported_provider");
  const parsed = PhonicWebhookPayload.safeParse(row.payload);
  if (!parsed.success) throw new PermanentError("payload_schema_mismatch");
  const ev = normalizePhonicEvent(parsed.data);
  const { agentId, tenantId } = await resolveAgent(db, ev);

  const { data: callId, error } = await db.rpc("apply_call_snapshot", {
    p_tenant_id: tenantId,
    p_agent_id: agentId,
    p_provider_conversation_id: ev.providerConversationId,
    p_call: {
      caller_e164: ev.callerE164,
      caller_withheld: ev.callerWithheld,
      dialed_e164: ev.dialedE164,
      started_at: ev.startedAt,
      ended_at: ev.endedAt,
      duration_seconds: ev.durationSeconds,
      ended_by: ev.endedBy,
      summary: ev.summary,
      status: ev.status,
      transferred_to_e164: ev.transferredToE164,
      recording_state: ev.recordingAvailableAtProvider ? "pending" : "none",
    },
    p_turns: ev.turns.map((t) => ({
      seq: t.seq,
      speaker: t.speaker,
      started_at: t.startedAt,
      duration_ms: t.durationMs,
      text: t.text,
    })),
    p_full: ev.full,
    p_event_at: ev.eventAt,
  });
  if (error) {
    if (error.code === "P0002" || error.code === "23503" || error.code === "23514") {
      throw new PermanentError(`snapshot_rejected_${error.code}`);
    }
    throw new Error("snapshot_failed");
  }

  // Link the call to a customer (and open a job for a lead or callback). A failure here is transient:
  // the inbox row is retried, and the snapshot above is idempotent, so no call is lost.
  let linkedCallId: string | null = typeof callId === "string" ? callId : null;
  if (!linkedCallId) {
    const { data: found, error: findError } = await db
      .from("calls")
      .select("id")
      .eq("provider", "phonic")
      .eq("provider_conversation_id", ev.providerConversationId)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (findError || !found) throw new Error("link_lookup_failed");
    linkedCallId = found.id as string;
  }
  const { error: linkError } = await db.rpc("link_call_contact", { p_tenant_id: tenantId, p_call_id: linkedCallId });
  if (linkError) throw new Error("link_failed");
  // Language, urgency, callback and disposition from our own tool calls and intents (never the model summary).
  const { error: artifactError } = await db.rpc(SERVICE_RPC.linkConversationArtifacts, { p_tenant_id: tenantId, p_call_id: linkedCallId });
  if (artifactError) throw new Error("artifacts_link_failed");
  // Transfer follow-up and loop alert (S3 L7). Idempotent, so a retry of the inbox row is safe.
  const { error: transferError } = await db.rpc(SERVICE_RPC.callTransferChecks, { p_tenant_id: tenantId, p_call_id: linkedCallId });
  if (transferError) throw new Error("transfer_checks_failed");
  return tenantId;
}

/**
 * Claims a bounded batch with leases, applies each event idempotently, retries transient
 * failures with backoff and dead-letters permanent ones. Safe to run concurrently.
 */
export async function processInboxBatch(
  options: { batch?: number; leaseSeconds?: number } = {},
  db: SupabaseClient = createServiceClient(),
): Promise<BatchResult> {
  const { data: rows, error } = await db.rpc("inbox_claim", {
    p_batch: options.batch ?? 10,
    p_lease_seconds: options.leaseSeconds ?? 60,
  });
  if (error) throw new Error("inbox_claim_failed");

  const result: BatchResult = { claimed: rows?.length ?? 0, processed: 0, retried: 0, dead: 0 };
  for (const row of (rows ?? []) as InboxRow[]) {
    try {
      const tenantId = await applyEvent(db, row);
      const { error: doneError } = await db.rpc("inbox_complete", { p_id: row.id, p_tenant_id: tenantId });
      if (doneError) throw new Error("inbox_complete_failed");
      result.processed += 1;
    } catch (err) {
      const permanent = err instanceof PermanentError;
      const message = err instanceof Error ? err.message : "unknown_error";
      const { data: state } = await db.rpc("inbox_fail", {
        p_id: row.id,
        p_error: message,
        p_permanent: permanent,
      });
      if (state === "dead") result.dead += 1;
      else result.retried += 1;
    }
  }
  return result;
}
