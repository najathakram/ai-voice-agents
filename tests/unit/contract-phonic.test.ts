import { describe, expect, it, vi } from "vitest";
import { createPhonicClient } from "@/integrations/phonic/client";
import { normalizePhonicEvent } from "@/integrations/phonic/normalize";
import { buildReconciledPayload } from "@/integrations/phonic/reconciled";
import { PhonicEnvelope, PhonicWebhookPayload } from "@/integrations/phonic/webhook-schema";
import { contractFixture } from "../support/contract-fixture";

/** The adapter against Phonic's own published shapes (tests/fixtures/contracts/phonic). No network. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Phonic webhooks (official doc examples)", () => {
  it("conversation.ended: envelope, schema and normalized call", () => {
    const wire = contractFixture<{ event_type: string }>("phonic", "webhook-conversation-ended");
    expect(PhonicEnvelope.parse(wire).data.conversation.id).toBe("conv_894dcb66-c3dd-4160-8606-30387e8ab9b5");
    const e = normalizePhonicEvent(PhonicWebhookPayload.parse(wire));
    expect(e).toMatchObject({
      eventType: "conversation.ended",
      eventAt: "2025-07-14T11:36:33.768Z",
      providerAgentId: "agent_123",
      providerProjectId: "proj_8e5bdac5-868d-46fa-b397-439e777f7bfd",
      callerE164: "+17124583766",
      dialedE164: "+19189397081",
      startedAt: "2025-07-14T11:35:40.617Z",
      endedAt: "2025-07-14T11:36:27.154Z",
      durationSeconds: 47,
      endedBy: "user",
      status: "completed",
      full: true,
    });
    // The example's audio_url is the placeholder "...": a non-empty value means audio exists.
    expect(e.recordingAvailableAtProvider).toBe(true);
    // The one item has only a live transcript; its duration_ms (26.71) is not a whole number.
    expect(e.turns).toEqual([{ seq: 0, speaker: "assistant", startedAt: "2025-07-14T11:35:41.717Z", durationMs: 27, text: "Hey, how can I help?" }]);
  });

  it("conversation.analysis and conversation.transferred parse and normalize", () => {
    const analysis = normalizePhonicEvent(PhonicWebhookPayload.parse(contractFixture("phonic", "webhook-conversation-analysis")));
    expect(analysis).toMatchObject({ eventType: "conversation.analysis", full: false, callerE164: "+17124583766", dialedE164: "+19189397081" });
    const transferred = normalizePhonicEvent(PhonicWebhookPayload.parse(contractFixture("phonic", "webhook-conversation-transferred")));
    expect(transferred).toMatchObject({ eventType: "conversation.transferred", full: false, transferredToE164: "+15551234567" });
    // KNOWN GAP (docs examples): both events name only the conversation, no agent and no project. process.ts resolveAgent
    // refuses an event without an agent id ("event_without_agent"), so a real analysis or transferred event would go dead.
    expect([analysis.providerAgentId, analysis.providerProjectId, transferred.providerAgentId, transferred.providerProjectId]).toEqual([null, null, null, null]);
  });
});

describe("Phonic REST (OpenAPI shapes)", () => {
  it("getConversation reads the Conversation object and keeps what normalization needs", async () => {
    const seen: string[] = [];
    const client = createPhonicClient({
      apiKey: "synthetic",
      fetch: (async (url: string) => {
        seen.push(url);
        return json(contractFixture("phonic", "rest-conversation-get"));
      }) as unknown as typeof fetch,
    });
    const r = await client.getConversation("conv_894dcb66-c3dd-4160-8606-30387e8ab9b5", { audioContainer: "wav" });
    expect(seen[0]).toBe("https://api.phonic.ai/v1/conversations/conv_894dcb66-c3dd-4160-8606-30387e8ab9b5?audio_container=wav");
    expect(r.ok && r.data).toMatchObject({ id: "conv_894dcb66-c3dd-4160-8606-30387e8ab9b5", agent: { id: "agent_123" }, summary: "SYNTHETIC summary text." });
    if (!r.ok) throw new Error("expected ok");
    const normalized = normalizePhonicEvent({ ...buildReconciledPayload(r.data), event_type: "conversation.ended" });
    expect(normalized).toMatchObject({ callerE164: "+17124583766", dialedE164: "+19189397081", summary: "SYNTHETIC summary text.", status: "completed" });
    // The second item has all three transcripts: the redacted one wins.
    expect(normalized.turns.map((t) => [t.speaker, t.text])).toEqual([
      ["assistant", "Hey, how can I help?"],
      ["caller", "redacted words"],
    ]);
  });

  it("listConversations reads conversations and pagination.next_cursor, and sends the documented query names", async () => {
    const seen: URL[] = [];
    const client = createPhonicClient({
      apiKey: "synthetic",
      fetch: (async (url: string) => {
        seen.push(new URL(url));
        return json(contractFixture("phonic", "rest-conversations-list"));
      }) as unknown as typeof fetch,
    });
    const r = await client.listConversations({ project: "main", startedAtMin: new Date("2025-07-14T00:00:00Z"), startedAtMax: new Date("2025-07-15T00:00:00Z"), after: "conv_x", limit: 2 });
    if (!r.ok) throw new Error("expected ok");
    expect(r.data.conversations.map((c) => c.id)).toEqual(["conv_894dcb66-c3dd-4160-8606-30387e8ab9b5", "conv_00000000-0000-4000-8000-000000000002"]);
    expect(r.data.nextCursor).toBe("conv_00000000-0000-4000-8000-000000000002");
    // Query parameter names from the OpenAPI /conversations parameters list.
    expect([...seen[0]!.searchParams.keys()].sort()).toEqual(["after", "limit", "project", "started_at_max", "started_at_min"]);
    expect(seen[0]!.searchParams.get("started_at_min")).toBe("2025-07-14T00:00:00.000Z");
  });

  it("Q124: an odd welcome_message reads as none and does not take its conversation out of the listing", async () => {
    const listed = contractFixture<{ conversations: Array<Record<string, unknown>> }>("phonic", "rest-conversations-list");
    const body = { ...listed, conversations: [{ ...listed.conversations[0], welcome_message: 42 }] };
    const client = createPhonicClient({ apiKey: "synthetic", fetch: (async () => json(body)) as unknown as typeof fetch });
    const r = await client.listConversations({ project: "main", startedAtMin: new Date("2025-07-14T00:00:00Z"), startedAtMax: new Date("2025-07-15T00:00:00Z"), limit: 2 });
    expect(r).toMatchObject({ ok: true, data: { conversations: [{ id: listed.conversations[0]!.id, welcome_message: null }] } });
  });

  it("Q88: a request with no body says no Content-Type; one with a body does", async () => {
    const types: Array<string | null> = [];
    const client = createPhonicClient({
      apiKey: "synthetic",
      fetch: (async (_url: string, init: RequestInit) => {
        types.push(new Headers(init.headers).get("content-type"));
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    await client.deleteConversation("conv_x");
    await client.createTool("synthetic-project", { name: "synthetic_tool" });
    expect(types).toEqual([null, "application/json"]);
  });

  it.each([{ success: false }, {}, null])("Q124: a 200 that does not say success is not a delete (%o)", async (body) => {
    const client = createPhonicClient({ apiKey: "synthetic", fetch: (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch });
    expect(await client.deleteConversation("conv_x")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("Q88: deleteConversation sends DELETE /conversations/{id}, and a 409 (call still running) is not success", async () => {
    const seen: string[] = [];
    let status = 200;
    const client = createPhonicClient({
      apiKey: "synthetic",
      fetch: (async (url: string, init: RequestInit) => {
        seen.push(`${init.method} ${url}`);
        return new Response(JSON.stringify({ success: status === 200 }), { status });
      }) as unknown as typeof fetch,
    });
    expect((await client.deleteConversation("conv_x")).ok).toBe(true);
    status = 409;
    expect(await client.deleteConversation("conv_x")).toEqual({ ok: false, reason: "conflict" });
    expect(seen[0]).toBe("DELETE https://api.phonic.ai/v1/conversations/conv_x");
  });
});

describe("one odd line never costs the call, on both routes", () => {
  const ID = "conv_894dcb66-c3dd-4160-8606-30387e8ab9b5";
  const LINES = [
    { role: "assistant", live_transcript: "first" },
    { role: "system", live_transcript: "private words" },
    { role: "system", live_transcript: "private words", tool_calls: [{ tool: { name: "decline_recording_0a1b" } }] },
    "not a line",
    { role: "user", live_transcript: "kept too", duration_ms: -1 },
    { item_idx: 9, role: "user", live_transcript: "last" },
  ];

  async function bothRoutes() {
    const wire = contractFixture<{ data: { conversation: Record<string, unknown> } }>("phonic", "webhook-conversation-ended");
    wire.data.conversation.items = LINES;
    const listed = contractFixture<{ conversations: Array<Record<string, unknown>> }>("phonic", "rest-conversations-list");
    const body = { ...listed, conversations: [{ ...listed.conversations[0], id: ID, items: LINES }] };
    const client = createPhonicClient({ apiKey: "synthetic", fetch: (async () => json(body)) as unknown as typeof fetch });
    const r = await client.listConversations({ project: "main", startedAtMin: new Date("2025-07-14T00:00:00Z"), startedAtMax: new Date("2025-07-15T00:00:00Z") });
    if (!r.ok || !r.data.conversations[0]) throw new Error("the conversation was not listed");
    return [
      normalizePhonicEvent(PhonicWebhookPayload.parse(wire)),
      normalizePhonicEvent({ ...buildReconciledPayload(r.data.conversations[0]), event_type: "conversation.ended" }),
    ];
  }

  it("keeps the other lines under the same numbers, keeps a left-out line's tool names, and logs a count", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const e of await bothRoutes()) {
      expect(e.turns.map((t) => [t.seq, t.speaker, t.text])).toEqual([
        [0, "assistant", "first"],
        [4, "caller", "kept too"],
        [9, "caller", "last"],
      ]);
      expect(e.declineToolCalled).toBe(true);
    }
    expect(log.mock.calls).toEqual([[`phonic_lines_left_out 3 ${ID}`], [`phonic_lines_left_out 3 ${ID}`]]);
    log.mockRestore();
  });
});
