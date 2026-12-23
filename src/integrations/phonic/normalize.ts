import type { NormalizedCallEvent, NormalizedTurn } from "@/modules/calls/types";
import type { PhonicWebhookPayload } from "./webhook-schema";

const E164 = /^\+[1-9][0-9]{6,14}$/;

/** Returns E.164 or null. Phonic sends the literal "anonymous" for withheld caller id. */
export function toE164(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  return E164.test(v) ? v : null;
}

function iso(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

const FAILED_ENDINGS = new Set([
  "error",
  "configuration_endpoint_timed_out",
  "configuration_endpoint_error",
  "configuration_endpoint_invalid_response",
]);

/** Maps a validated Phonic payload to the provider-neutral call event. Pure. */
export function normalizePhonicEvent(payload: PhonicWebhookPayload): NormalizedCallEvent {
  const conv = payload.data.conversation;
  const callInfo = payload.data.call_info ?? null;
  const rawFrom = callInfo?.from_phone_number ?? null;
  const base = {
    provider: "phonic" as const,
    eventType: payload.event_type,
    eventAt: iso(payload.created_at) ?? new Date(0).toISOString(),
    providerConversationId: conv.id,
    providerAgentId: conv.agent?.id ?? null,
    providerProjectId: conv.project?.id ?? null,
    callerE164: toE164(rawFrom),
    callerWithheld: rawFrom === "anonymous",
    dialedE164: toE164(callInfo?.to_phone_number ?? null),
  };

  switch (payload.event_type) {
    case "conversation.ended": {
      const c = payload.data.conversation;
      const all: NormalizedTurn[] = c.items.map((item, index) => ({
        seq: item.item_idx ?? index,
        speaker: item.role === "user" ? "caller" : "assistant",
        startedAt: iso(item.started_at),
        durationMs: item.duration_ms == null ? null : Math.round(item.duration_ms),
        // The redacted text wins whenever Phonic sends one (null or missing means none, an empty string is an answer);
        // otherwise the post-call (higher accuracy) transcript, then the live one.
        text: (item.redacted_transcript ?? item.post_call_transcript ?? item.live_transcript ?? "").trim(),
      }));
      return {
        ...base,
        full: true,
        status: c.ended_by && FAILED_ENDINGS.has(c.ended_by) ? "failed" : "completed",
        startedAt: iso(c.started_at),
        endedAt: iso(c.ended_at),
        durationSeconds: c.duration_ms == null ? null : Math.round(c.duration_ms / 1000),
        endedBy: c.ended_by ?? null,
        summary: c.summary?.trim() || null,
        transferredToE164: null,
        recordingAvailableAtProvider: Boolean(c.audio_url),
        turns: all.filter((t, i) => t.text.length > 0 && c.items[i]!.role !== "unread"),
        unread: all.filter((_, i) => c.items[i]!.role === "unread").map((t) => ({ ...t, speaker: "caller" as const })),
        // Tool names carry a per-agent suffix; the result does not matter, the caller still said no (Q88).
        declineToolCalled: c.items.some((item) => item.tool_calls?.some((call) => call?.tool.name.startsWith("decline_recording"))),
      };
    }
    case "conversation.transferred":
      return {
        ...base,
        full: false,
        status: "in_progress",
        startedAt: null,
        endedAt: null,
        durationSeconds: null,
        endedBy: null,
        summary: null,
        transferredToE164: toE164(payload.data.transferred_to ?? null),
        recordingAvailableAtProvider: false,
        turns: [],
        unread: [],
        declineToolCalled: false,
      };
    case "conversation.analysis":
      return {
        ...base,
        full: false,
        status: "in_progress",
        startedAt: null,
        endedAt: null,
        durationSeconds: null,
        endedBy: null,
        summary: null,
        transferredToE164: null,
        recordingAvailableAtProvider: false,
        turns: [],
        unread: [],
        declineToolCalled: false,
      };
  }
}
