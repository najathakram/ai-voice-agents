/**
 * SYNTHETIC Phonic webhook payloads. Structure follows docs/contracts/provider-contracts.md §1.4
 * (official docs + phonic@0.33.12 types). Values are invented; no real caller data.
 */
import { randomUUID } from "node:crypto";
import { Webhook } from "svix";

export function conversationId(): string {
  return `conv_${randomUUID()}`;
}

/** ISO time `seconds` after `base`. Fixture calls default to one hour ago so 7-day metrics see them. */
function at(base: Date, seconds: number): string {
  return new Date(base.getTime() + seconds * 1000).toISOString();
}

export function endedPayload(opts: { conversationId: string; agentId: string; projectId: string; from?: string; startedAt?: Date; greeting?: string }) {
  const t0 = opts.startedAt ?? new Date(Date.now() - 3600_000);
  return {
    event_type: "conversation.ended",
    created_at: at(t0, 121),
    data: {
      conversation: {
        id: opts.conversationId,
        agent: { id: opts.agentId, name: "synthetic-receptionist", is_deleted: false },
        project: { id: opts.projectId, name: "main" },
        workspace: "synthetic",
        summary: "SYNTHETIC: caller asked about a roof leak repair and requested a callback.",
        duration_ms: 125400,
        audio_url: "https://audio.synthetic.test/conv.wav.gz",
        started_at: at(t0, 0),
        ended_at: at(t0, 125.4),
        ended_by: "user",
        welcome_message: opts.greeting,
        live_transcript: "synthetic",
        items: [
          { item_idx: 0, role: "assistant", live_transcript: "Thanks for calling. I'm the virtual receptionist; this call may be recorded.", started_at: at(t0, 0.5), duration_ms: 4200, tool_calls: [] },
          { item_idx: 1, role: "user", live_transcript: "hi my roof is leakin", post_call_transcript: "Hi, my roof is leaking.", started_at: at(t0, 5), duration_ms: 2100, tool_calls: [] },
          { item_idx: 2, role: "assistant", live_transcript: "", started_at: at(t0, 7.5), duration_ms: 0, tool_calls: [] },
        ],
      },
      call_info: { from_phone_number: opts.from ?? "+15550100001", to_phone_number: "+15550100002" },
    },
  };
}

export function transferredPayload(opts: { conversationId: string; agentId: string; projectId: string }) {
  return {
    event_type: "conversation.transferred",
    created_at: new Date(Date.now() - 3600_000 + 90_000).toISOString(),
    data: {
      conversation: {
        id: opts.conversationId,
        agent: { id: opts.agentId },
        project: { id: opts.projectId },
        items: [{ role: "assistant", text: "Let me transfer you now." }],
      },
      transferred_to: "+15550100009",
      call_info: { from_phone_number: "anonymous", to_phone_number: "+15550100002" },
    },
  };
}

/** Signs like Svix does: HMAC-SHA256 over `id.timestamp.body` with the whsec_ secret. */
export function signedHeaders(body: string, secret: string, opts: { msgId?: string; at?: Date } = {}): Headers {
  const msgId = opts.msgId ?? `msg_${randomUUID()}`;
  const at = opts.at ?? new Date();
  const signature = new Webhook(secret).sign(msgId, at, body);
  return new Headers({
    "content-type": "application/json",
    "svix-id": msgId,
    "svix-timestamp": Math.floor(at.getTime() / 1000).toString(),
    "svix-signature": signature,
  });
}
