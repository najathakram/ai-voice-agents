import { z } from "zod";
import { ConversationEndedPayload, ToolCalls } from "./webhook-schema";
import type { PhonicConversation } from "./client";

/**
 * `conversation.reconciled` is OUR event type: a conversation we read from Phonic ourselves, stored in the queue as
 * if it had arrived. It is never a wire type (PHONIC_EVENT_TYPES does not list it), so a signed webhook that claims
 * it is acknowledged and dropped by ingest.
 */
export const RECONCILED_EVENT_TYPE = "conversation.reconciled";

export const ConversationReconciledPayload = ConversationEndedPayload.extend({
  event_type: z.literal(RECONCILED_EVENT_TYPE),
});
export type ConversationReconciledPayload = z.infer<typeof ConversationReconciledPayload>;

/** Stands in for the provider's audio link: the queue row says "there is audio", never holds the bearer link. */
export const AUDIO_PRESENT_MARKER = "provider-audio-available";

/**
 * The payload we store for a conversation read through the REST API: only the fields processing consumes, and no
 * audio link (a bearer link to caller audio must not sit in a queue row).
 */
export function buildReconciledPayload(conversation: PhonicConversation): ConversationReconciledPayload {
  return {
    event_type: RECONCILED_EVENT_TYPE,
    created_at: conversation.ended_at ?? conversation.started_at ?? new Date().toISOString(),
    data: {
      conversation: {
        id: conversation.id,
        agent: conversation.agent ? { id: conversation.agent.id } : null,
        project: conversation.project ? { id: conversation.project.id } : null,
        summary: conversation.summary ?? null,
        duration_ms: conversation.duration_ms ?? null,
        audio_url: conversation.audio_url ? AUDIO_PRESENT_MARKER : null,
        started_at: conversation.started_at ?? null,
        ended_at: conversation.ended_at ?? null,
        ended_by: conversation.ended_by ?? null,
        welcome_message: conversation.welcome_message ?? null,
        items: conversation.items.map((item) => ({
          item_idx: item.item_idx,
          role: item.role,
          live_transcript: item.live_transcript ?? null,
          post_call_transcript: item.post_call_transcript ?? null,
          redacted_transcript: item.redacted_transcript ?? null,
          started_at: item.started_at ?? null,
          duration_ms: item.duration_ms ?? null,
          tool_calls: ToolCalls.parse(item.tool_calls), // tool names only
        })),
      },
      call_info: conversation.call_info
        ? {
            from_phone_number: conversation.call_info.from_phone_number ?? null,
            to_phone_number: conversation.call_info.to_phone_number ?? null,
          }
        : null,
    },
  };
}

/**
 * Full snapshot only when the post-call pass is done: the call ended and every caller turn has its post-call
 * transcript. Anything less lands as a partial snapshot (turns kept, nothing replaced) and the repair pass looks
 * again once, with a looser rule (process.ts parseEvent). Assistant turns have no post-call pass in the contract
 * (UNVERIFIED, provider-contracts.md 1.5).
 */
export function isFullReconciledSnapshot(payload: ConversationReconciledPayload): boolean {
  const c = payload.data.conversation;
  if (!c.ended_at) return false;
  // No caller turn at all (an answer that left items out) is not proof the post-call pass is done: partial.
  return c.items.some((item) => item.role === "user") && c.items.every((item) => item.role !== "user" || (item.post_call_transcript ?? "").trim().length > 0);
}
