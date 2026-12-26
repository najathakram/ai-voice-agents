import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePhonicEvent } from "@/integrations/phonic/normalize";
import {
  ConversationReconciledPayload,
  RECONCILED_EVENT_TYPE,
  isFullReconciledSnapshot,
} from "@/integrations/phonic/reconciled";
import { PhonicWebhookPayload } from "@/integrations/phonic/webhook-schema";
import { HOLDING_GREETING } from "@/modules/receptionist/holding-lines";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { ensureBillingAlertWired } from "@/modules/billing/wire";
import { BillingPermanentError, handleStripeInboxRow } from "@/modules/billing/events";
import { createServiceClient } from "@/server/supabase-admin";
import { createBillingNotifier } from "@/modules/billing/notifier";
import { applyTwilioInboxRow, InboundPermanentError } from "@/modules/texts/inbound";
import { raiseUnconfirmedBooking } from "./booking-claim";
import { queuePhonicDelete, tellRefusal } from "./held";
import { COPY_JOB_EVENT_TYPE, COPY_JOB_PREFIX } from "./recording-copy";
import { REPAIR_KEY_PREFIX } from "./reconcile";
import { refusalSource } from "./refusal-words";
import { raiseSafetyWordUrgent } from "./safety-words";
import type { NormalizedCallEvent } from "./types";

interface InboxRow {
  id: number;
  provider: string;
  dedupe_key: string;
  event_type: string;
  payload: unknown;
  claim_token: string;
  attempts: number;
  max_attempts: number;
}

/** What a failed row is settled and reported with, filled in as the handler learns it. */
interface RowContext {
  tenantId: string | null;
  /** Set for a call event that carries the caller's refusal. */
  refusedConversation?: string;
}

export interface BatchResult {
  claimed: number;
  processed: number;
  retried: number;
  dead: number;
  /** Rows another worker owned by the time this one finished (lease lost): left to that worker. */
  fenced: number;
  /** Rows left unrun because the lease was nearly spent: they are reclaimed when it expires. */
  deferred: number;
  /** Rows whose settle call (inbox_fail) itself failed: the row waits for its lease and is retried then. */
  errors: number;
}

/** A row can run several Stripe calls (20 s timeout each); with less than this left on the lease, start no new row. */
const ROW_MARGIN_MS = 30_000;

class PermanentError extends Error {}

/**
 * Resolves the tenant from the verified provider agent mapping (never from caller data). The official analysis and
 * transferred payloads name no agent: they belong to the tenant of the call row the ended event wrote. A conversation
 * with no row yet is a transient error (retried with backoff, dead after the attempt cap), never a guessed tenant.
 */
async function resolveAgent(db: SupabaseClient, ev: NormalizedCallEvent) {
  if (!ev.providerAgentId) {
    const { data, error } = await db
      .from("calls")
      .select("agent_id, tenant_id")
      .eq("provider", "phonic")
      .eq("provider_conversation_id", ev.providerConversationId)
      .maybeSingle();
    if (error) throw new Error("call_lookup_failed");
    if (!data) {
      // A conversation the owner had deleted is finished for good: no row will ever follow, so no retry and no dead row.
      const { data: gone, error: goneError } = await db
        .from("deleted_conversations")
        .select("tenant_id")
        .eq("provider", "phonic")
        .eq("provider_conversation_id", ev.providerConversationId)
        .maybeSingle();
      if (goneError) throw new Error("call_lookup_failed");
      if (gone) return { agentId: null, tenantId: gone.tenant_id as string, deleted: true };
      // Q124: nor after a holding-line call: it was counted and no row is written for it.
      const { data: held, error: heldError } = await db.from("service_held_calls").select("tenant_id").eq("provider_conversation_id", ev.providerConversationId).maybeSingle();
      if (heldError) throw new Error("call_lookup_failed");
      if (held) return { agentId: null, tenantId: held.tenant_id as string, deleted: true };
      throw new Error("call_not_yet_known");
    }
    return { agentId: data.agent_id as string | null, tenantId: data.tenant_id as string, deleted: false };
  }
  // No status filter on purpose (P51): an event that names a known provider agent is stored whatever the agent's status, because
  // losing a real call is worse than keeping one. Only reconcile (which polls the provider) reads active agents alone.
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
  return { agentId: data.id as string, tenantId: data.tenant_id as string, deleted: false };
}

/** Applies a Stripe row through the billing handlers; returns the tenant (or null for an event that is not ours). */
async function applyStripeEvent(_db: SupabaseClient, row: InboxRow, ctx: RowContext): Promise<string | null> {
  try {
    const tenantId = await handleStripeInboxRow(row);
    ctx.tenantId = tenantId;
    return tenantId;
  } catch (err) {
    if (err instanceof BillingPermanentError) throw new PermanentError(err.message);
    throw err;
  }
}

/**
 * A wire event normalizes as it is. A `conversation.reconciled` row (our own read of the conversation) normalizes as an
 * ended conversation, but lands as a FULL snapshot only when the post-call pass is done (isFullReconciledSnapshot);
 * otherwise it is partial and never replaces transcript turns. The repair row is the last look: it is also full when the
 * call has ended and has words.
 */
function parseEvent(row: InboxRow): NormalizedCallEvent {
  if (row.event_type === RECONCILED_EVENT_TYPE) {
    const parsed = ConversationReconciledPayload.safeParse(row.payload);
    if (!parsed.success) throw new PermanentError("payload_schema_mismatch");
    const ev = normalizePhonicEvent({ ...parsed.data, event_type: "conversation.ended" });
    // The repair look keeps what there is (live words where the better ones are missing), so the transcript and audio are saved.
    const lastLook = row.dedupe_key.startsWith(REPAIR_KEY_PREFIX) && Boolean(ev.endedAt) && ev.turns.length > 0;
    // Full also needs the project named; with no agent, resolveAgent takes the tenant from the existing calls row instead.
    const full = (lastLook || isFullReconciledSnapshot(parsed.data)) && Boolean(parsed.data.data.conversation.project?.id);
    return { ...ev, eventType: RECONCILED_EVENT_TYPE, full };
  }
  const parsed = PhonicWebhookPayload.safeParse(row.payload);
  if (!parsed.success) throw new PermanentError("payload_schema_mismatch");
  return normalizePhonicEvent(parsed.data);
}

async function applyPhonicEvent(db: SupabaseClient, row: InboxRow, ctx: RowContext): Promise<string> {
  const ev = parseEvent(row);
  const greeted = (row.payload as { data: { conversation: { welcome_message?: unknown } } }).data.conversation.welcome_message === HOLDING_GREETING;
  const { agentId, tenantId, deleted } = await resolveAgent(db, ev);
  ctx.tenantId = tenantId; // from here a failure belongs to this tenant
  if (deleted) return tenantId;
  // Q137: the holding line plays no recording notice, so its call keeps the row and none of the content. It has no tools: a call
  // in which one ran was answered by the receptionist and stays an ordinary call.
  const { data: tools, error: toolsError } = greeted
    ? await db.from("tool_calls").select("id").eq("tenant_id", tenantId).eq("provider_conversation_id", ev.providerConversationId).limit(1)
    : { data: [], error: null };
  if (toolsError) throw new Error("tool_lookup_failed");
  const holdingLine = greeted && !tools?.length;
  if (ev.unread.length > 0) await createBillingNotifier(db).notify({ kind: "billing_attention", tenantId: null, subjectId: null, dedupeKey: `phonic_lines_unread:${new Date().toISOString().slice(0, 10)}` });

  // Q88, after-call check: a refusal the tool did not save (it failed, or was never called) is saved before anything is
  // stored. A failure here retries the row with nothing written.
  const refused = refusalSource(ev);
  if (refused) {
    ctx.refusedConversation = ev.providerConversationId;
    // Told before the last try: a crash or timeout in it dead-letters the row inside the database, where no code of ours runs.
    if (row.attempts >= row.max_attempts) await tellRefusal(db, tenantId, ev.providerConversationId);
    const { error: refuseError } = await db.rpc(SERVICE_RPC.recordingRefuse, { p_tenant_id: tenantId, p_conversation_id: ev.providerConversationId, p_source: refused });
    // Q135: the database takes no row for a conversation this owner deleted (P0005). Nothing is stored; Phonic's copy goes.
    if (refuseError?.code === "P0005") {
      await queuePhonicDelete(db, tenantId, ev.providerConversationId, refused);
      return tenantId;
    }
    if (refuseError) throw new Error("recording_refuse_failed");
  }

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
      summary: holdingLine ? null : ev.summary,
      status: ev.status,
      transferred_to_e164: ev.transferredToE164,
      recording_state: ev.recordingAvailableAtProvider && !holdingLine ? "pending" : "none",
    },
    p_turns: (holdingLine ? [] : ev.turns).map((t) => ({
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

  // No id back: the conversation was deleted on request (apply_call_snapshot wrote nothing). The event is finished.
  if (callId === null) {
    // Q135: deleted after the refusal was saved above, and the delete took that record with it.
    if (refused) await queuePhonicDelete(db, tenantId, ev.providerConversationId, refused);
    return tenantId;
  }

  // Link the call to a customer (and open a job for a lead or callback). A failure here is transient:
  // the inbox row is retried, and the snapshot above is idempotent, so no call is lost.
  const linkedCallId = callId as string;
  // X6: a safety word the caller said on a call the receptionist did not flag becomes an urgent intent, so the link below marks it urgent.
  await raiseSafetyWordUrgent(db, tenantId, ev);
  // Q185: "booked" said with no confirmed visit asks for a call back. Retried, but on the last try the call matters more than the flag.
  if ((ev.full || ev.endedAt) && !holdingLine && !refused)
    await raiseUnconfirmedBooking(db, tenantId, linkedCallId, ev).catch((e: unknown) => {
      if (row.attempts < row.max_attempts) throw e;
      console.error("booking_claim_flag_failed", row.id);
    });
  // Language, urgency, callback and disposition from our own tool calls and intents (never the model summary).
  // First, so link_call_contact below reads the call's real disposition when it decides whether to open a job.
  const { error: artifactError } = await db.rpc(SERVICE_RPC.linkConversationArtifacts, { p_tenant_id: tenantId, p_call_id: linkedCallId });
  if (artifactError) throw new Error("artifacts_link_failed");
  // Q178: after the safety alert above, as the delete cannot be undone. On the first reading of an ended call, before the steps
  // below can fail: a full reading may never come (no spoken line, or the owner deletes the customer first).
  if (holdingLine && (ev.full || ev.endedAt)) await queuePhonicDelete(db, tenantId, ev.providerConversationId, undefined, { id: linkedCallId, full: ev.full });
  // Visits the receptionist booked on this call point at the call row now, so it reads booked (Q45). Idempotent; a failure retries the row.
  const { error: visitLinkError } = await db.rpc(SERVICE_RPC.appointmentLinkConversation, { p_tenant_id: tenantId, p_call_id: linkedCallId });
  if (visitLinkError) throw new Error("visit_link_failed");
  const { error: linkError } = await db.rpc("link_call_contact", { p_tenant_id: tenantId, p_call_id: linkedCallId });
  if (linkError) throw new Error("link_failed");
  // Transfer follow-up and loop alert (S3 L7). Idempotent, so a retry of the inbox row is safe.
  const { error: transferError } = await db.rpc(SERVICE_RPC.callTransferChecks, { p_tenant_id: tenantId, p_call_id: linkedCallId });
  if (transferError) throw new Error("transfer_checks_failed");

  if (ev.full && !holdingLine) await enqueueRecordingCopy(db, tenantId, linkedCallId, ev.providerConversationId);
  return tenantId;
}

/** One handler per provider. A provider not named here is a PermanentError (dead-lettered, never retried). */
type ProviderHandler = (db: SupabaseClient, row: InboxRow, ctx: RowContext) => Promise<string | null>;
const PROVIDER_HANDLERS: Record<string, ProviderHandler> = {
  phonic: applyPhonicEvent,
  stripe: applyStripeEvent,
  twilio: (db, row) => applyTwilioInboxRow(db, row),
};

async function applyEvent(db: SupabaseClient, row: InboxRow, ctx: RowContext): Promise<string | null> {
  const handler = Object.hasOwn(PROVIDER_HANDLERS, row.provider) ? PROVIDER_HANDLERS[row.provider] : undefined;
  if (!handler) throw new PermanentError("unsupported_provider");
  return handler(db, row, ctx);
}

/**
 * After a full snapshot with a recording waiting at the provider (and the caller not refusing), queue ONE copy job.
 * Ids only: the provider's audio link is never stored in the queue; the job re-reads the conversation itself.
 * Idempotent (insert if absent), so a retried row cannot queue a second job and never revives a dead one.
 */
async function enqueueRecordingCopy(db: SupabaseClient, tenantId: string, callId: string, conversationId: string) {
  const { data: call, error } = await db
    .from("calls")
    .select("recording_state, consent_state")
    .eq("id", callId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error) throw new Error("recording_lookup_failed");
  if (!call || call.recording_state !== "pending" || call.consent_state === "refused") return;
  const { error: enqueueError } = await db.rpc("inbox_enqueue_if_absent", {
    p_provider: "phonic",
    p_dedupe_key: `${COPY_JOB_PREFIX}${conversationId}`,
    p_delivery_id: null,
    p_event_type: COPY_JOB_EVENT_TYPE,
    p_payload: { tenant_id: tenantId, call_id: callId, conversation_id: conversationId },
    p_lane: "job",
  });
  if (enqueueError) throw new Error("recording_enqueue_failed");
}

/**
 * Claims a bounded batch with leases, applies each event idempotently, retries transient
 * failures with backoff and dead-letters permanent ones. Safe to run concurrently.
 * Live webhooks (lane `event`) are claimed first; what is left of the batch goes to rows our own polling wrote
 * (lane `reconcile`), so a backlog of those can never hold up a live call. Lane `job` has its own routes.
 * Every settle call carries the row's claim token: a worker whose lease ran out changes nothing.
 */
export async function processInboxBatch(
  options: { batch?: number; leaseSeconds?: number } = {},
  db: SupabaseClient = createServiceClient(),
): Promise<BatchResult> {
  // Any route that drains the shared inbox can run a Stripe handler, so the alert hook is wired here, once.
  ensureBillingAlertWired();
  const startedAt = Date.now();
  const batch = options.batch ?? 10;
  const leaseSeconds = options.leaseSeconds ?? 60;
  const claimLane = async (lane: "event" | "reconcile", size: number): Promise<InboxRow[]> => {
    if (size <= 0) return [];
    const { data, error } = await db.rpc("inbox_claim", { p_batch: size, p_lease_seconds: leaseSeconds, p_lane: lane });
    if (error) throw new Error("inbox_claim_failed");
    return (data ?? []) as InboxRow[];
  };
  const events = await claimLane("event", batch);
  const rows = [...events, ...(await claimLane("reconcile", batch - events.length))];

  const result: BatchResult = { claimed: rows.length, processed: 0, retried: 0, dead: 0, fenced: 0, deferred: 0, errors: 0 };
  for (const [i, row] of rows.entries()) {
    // Rows run one after another on one lease: a row started after it ran out would run twice, so stop short of that.
    if (i > 0 && Date.now() - startedAt > leaseSeconds * 1000 - ROW_MARGIN_MS) {
      result.deferred = rows.length - i;
      break;
    }
    const ctx: RowContext = { tenantId: null };
    try {
      const tenantId = await applyEvent(db, row, ctx);
      const { data: settled, error: doneError } = await db.rpc("inbox_complete", {
        p_id: row.id,
        p_tenant_id: tenantId,
        p_claim_token: row.claim_token,
      });
      if (doneError) throw new Error("inbox_complete_failed");
      if (settled === false) result.fenced += 1;
      else result.processed += 1;
    } catch (err) {
      const permanent = err instanceof PermanentError || err instanceof InboundPermanentError;
      const message = err instanceof Error ? err.message : "unknown_error";
      // Before the row is settled dead at once; a row that runs out of tries was told on its last one.
      if (permanent && ctx.tenantId && ctx.refusedConversation) await tellRefusal(db, ctx.tenantId, ctx.refusedConversation);
      const { data: state, error: failError } = await db.rpc("inbox_fail", {
        p_id: row.id,
        p_error: message,
        p_permanent: permanent,
        p_claim_token: row.claim_token,
        p_tenant_id: ctx.tenantId,
      });
      if (failError) {
        // Not a fence: the row is still ours and waits for its lease. Ids and the error code only.
        result.errors += 1;
        console.error("inbox_fail_failed", row.id, failError.code ?? "unknown");
        continue;
      }
      if (state === "dead") result.dead += 1;
      else if (state === "failed") result.retried += 1;
      else result.fenced += 1;
    }
  }
  return result;
}
