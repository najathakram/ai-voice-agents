import { z } from "zod";

/**
 * Phonic post-call webhook payloads. Field names verified against the official docs and the
 * `phonic@0.33.12` SDK types (docs/contracts/provider-contracts.md §1.4, §1.5). Only fields we
 * consume are declared; unknown fields are tolerated (Phonic adds config echo fields).
 */
export const PHONIC_EVENT_TYPES = [
  "conversation.ended",
  "conversation.analysis",
  "conversation.transferred",
] as const;
export type PhonicEventType = (typeof PHONIC_EVENT_TYPES)[number];

const CallInfo = z
  .object({
    from_phone_number: z.string().nullish(),
    to_phone_number: z.string().nullish(),
    twilio_call_sid: z.string().nullish(),
  })
  .nullish();

/** Only the tool's name is read (documented, not yet seen live). A missing or odd value never rejects the payload. */
export const ToolCalls = z
  .array(z.object({ tool: z.object({ name: z.string() }) }).nullable().catch(null))
  .nullish()
  .catch(null);

const ConversationItem = z.object({
  item_idx: z.number().int().nonnegative().optional().catch(undefined),
  role: z.enum(["user", "assistant", "unread"]),
  live_transcript: z.string().nullish(),
  post_call_transcript: z.string().nullish(),
  redacted_transcript: z.string().nullish(),
  started_at: z.string().nullish().catch(null),
  // An odd length reads as none: the line keeps its words.
  duration_ms: z.number().nonnegative().nullish().catch(null),
  tool_calls: ToolCalls,
});

/**
 * The one line check, for the webhook and the REST read. A line that does not read becomes `unread` (our own role) and the
 * call is kept: its words are checked and never stored in the transcript, and its tool names stay. A line with no `item_idx`
 * is numbered by its place in what Phonic sent.
 */
export function readLines(conversationId: string, lines: unknown[]): z.output<typeof ConversationItem>[] {
  let leftOut = 0;
  const read = lines.flatMap((raw, index): z.output<typeof ConversationItem>[] => {
    const line = ConversationItem.safeParse(raw);
    if (line.success) return [{ ...line.data, item_idx: line.data.item_idx ?? index }];
    leftOut += 1;
    const odd = (raw ?? {}) as Record<string, unknown>;
    const words = [odd.redacted_transcript, odd.post_call_transcript, odd.live_transcript].find((t): t is string => typeof t === "string" && t.trim() !== "");
    return [{ item_idx: index, role: "unread", live_transcript: words, tool_calls: ToolCalls.parse(odd.tool_calls) }];
  });
  if (leftOut) console.error(`phonic_lines_left_out ${leftOut} ${conversationId}`);
  return read;
}

const ConversationRef = z.object({
  id: z.string().regex(/^conv_[0-9a-zA-Z-]{8,}$/, "unexpected conversation id format"),
  agent: z.object({ id: z.string().min(1), name: z.string().optional() }).nullish(),
  project: z.object({ id: z.string().min(1), name: z.string().optional() }).nullish(),
});

export const ConversationEndedPayload = z.object({
  event_type: z.literal("conversation.ended"),
  created_at: z.string(),
  data: z.object({
    conversation: ConversationRef.extend({
      summary: z.string().nullish(),
      duration_ms: z.number().nonnegative().nullish().catch(null),
      audio_url: z.string().nullish(),
      started_at: z.string().nullish(),
      ended_at: z.string().nullish(),
      ended_by: z.string().nullish(),
      welcome_message: z.string().nullish().catch(null),
      items: z.array(z.unknown()).default([]),
    }).transform((c) => ({ ...c, items: readLines(c.id, c.items) })),
    call_info: CallInfo,
  }),
});

export const ConversationAnalysisPayload = z.object({
  event_type: z.literal("conversation.analysis"),
  created_at: z.string(),
  data: z.object({ conversation: ConversationRef, call_info: CallInfo }),
});

export const ConversationTransferredPayload = z.object({
  event_type: z.literal("conversation.transferred"),
  created_at: z.string(),
  data: z.object({
    conversation: ConversationRef,
    transferred_to: z.string().nullish(),
    call_info: CallInfo,
  }),
});

export const PhonicWebhookPayload = z.discriminatedUnion("event_type", [
  ConversationEndedPayload,
  ConversationAnalysisPayload,
  ConversationTransferredPayload,
]);
export type PhonicWebhookPayload = z.infer<typeof PhonicWebhookPayload>;

/** Minimal routing view of a verified body. Unknown event types are ACKed but never stored. */
export const PhonicEnvelope = z.object({
  event_type: z.string().min(1).max(100),
  data: z.object({ conversation: z.object({ id: z.string().regex(/^conv_[0-9a-zA-Z-]{8,190}$/) }) }),
});
