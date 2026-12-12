import { describe, expect, it } from "vitest";
import { normalizePhonicEvent } from "@/integrations/phonic/normalize";
import { buildReconciledPayload } from "@/integrations/phonic/reconciled";
import { PhonicWebhookPayload } from "@/integrations/phonic/webhook-schema";
import { fakeConversation } from "../support/fake-phonic";
import { conversationId, endedPayload } from "../support/phonic-fixtures";

const ITEM = { item_idx: 0, role: "user", started_at: "2026-12-12T10:00:00.000Z", duration_ms: 1000 };
const ALL = { live_transcript: "live words", post_call_transcript: "post-call words", redacted_transcript: "redacted words" };

/** The same three-field turn through both inputs: a wire event, and a conversation we read ourselves. */
function turnsFor(fields: Record<string, string | null>) {
  const wire = endedPayload({ conversationId: conversationId(), agentId: "agent_x", projectId: "proj_x" });
  wire.data.conversation.items = [{ ...ITEM, ...fields, tool_calls: [] } as never];
  const fromWire = normalizePhonicEvent(PhonicWebhookPayload.parse(wire)).turns.map((t) => t.text);

  const convo = fakeConversation({ agentId: "agent_x", projectId: "proj_x", startedAt: new Date("2026-12-12T10:00:00Z") });
  convo.items = [{ ...ITEM, ...fields } as never];
  const reconciled = buildReconciledPayload(convo);
  const fromReconciled = normalizePhonicEvent({ ...reconciled, event_type: "conversation.ended" }).turns.map((t) => t.text);
  return { fromWire, fromReconciled };
}

describe("transcript turns prefer the redacted text", () => {
  it("uses the redacted text when all three fields are set, on both paths", () => {
    expect(turnsFor(ALL)).toEqual({ fromWire: ["redacted words"], fromReconciled: ["redacted words"] });
  });
  it("falls back to post-call, then live, when there is no redacted text", () => {
    expect(turnsFor({ ...ALL, redacted_transcript: null })).toEqual({ fromWire: ["post-call words"], fromReconciled: ["post-call words"] });
    expect(turnsFor({ live_transcript: "live words", post_call_transcript: null, redacted_transcript: null })).toEqual({
      fromWire: ["live words"],
      fromReconciled: ["live words"],
    });
  });
  it("treats an empty redacted string as the answer: the turn is dropped, the unredacted words are never stored", () => {
    expect(turnsFor({ ...ALL, redacted_transcript: "" })).toEqual({ fromWire: [], fromReconciled: [] });
  });
});
