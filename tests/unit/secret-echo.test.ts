import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";

// Q151: Phonic could echo the header we configured (`Bearer <agent id>.<secret>`) under a key we do not know. Synthetic only.

const SECRET = "whsec_" + Buffer.from("synthetic-signing-key-synthetic").toString("base64");
const AGENT = "00000000-0000-4000-8000-000000000000";
/** The shape of ours (43 base64url characters after the dot), spelled so no scanner takes it for a key. */
const PART = "not-a-real-secret_".repeat(3).slice(0, 43);
const CREDENTIAL = `${AGENT}.${PART}`;
const SENTENCE = "I hate to be the bearer of bad news. Bearer of this: my roof is leaking.";

const rpcs: { name: string; args: { p_payload?: unknown } }[] = [];
const db = {
  rpc: async (name: string, args: { p_payload?: unknown }) => {
    rpcs.push({ name, args });
    return { data: "inserted", error: null };
  },
};
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => db }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({ PHONIC_WEBHOOK_SECRET: SECRET }) }));
vi.mock("@/modules/calls/held", () => ({ holdCallIfOutOfService: async () => false, queuePhonicDelete: async () => undefined }));

const { ingestPhonicWebhook, scrubSecrets } = await import("@/modules/calls/ingest");
const { supabaseReconcileStore } = await import("@/modules/calls/reconcile");

beforeEach(() => {
  rpcs.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const payload = () => endedPayload({ conversationId: conversationId(), agentId: "agent_x", projectId: "proj_1" });
const deliver = async (body: unknown) => {
  const raw = JSON.stringify(body);
  return ingestPhonicWebhook(raw, signedHeaders(raw, SECRET));
};

describe("a tool secret Phonic echoes back", () => {
  it("is masked under a key we do not know, at any depth, and one fixed line is logged", async () => {
    const body = payload();
    const conversation = body.data.conversation as Record<string, unknown>;
    conversation.sent_with = [{ headers: { Authorization: `Bearer ${CREDENTIAL}` } }, [[`log: bearer ${CREDENTIAL.toUpperCase()}, sent`]]];
    conversation.note = `Authorization=Bearer%20${CREDENTIAL}`;
    conversation.summary = SENTENCE;
    expect((await deliver(body)).status).toBe(200);

    const stored = rpcs[0]!.args.p_payload as { data: { conversation: Record<string, unknown> } };
    expect(JSON.stringify(stored).toLowerCase()).not.toContain(PART);
    expect(stored.data.conversation.sent_with).toEqual([{ headers: { Authorization: "[removed]" } }, [["log: [removed], sent"]]]);
    expect(stored.data.conversation.note).toBe("Authorization=Bearer%20[removed]");
    expect(stored.data.conversation.summary).toBe(SENTENCE);
    expect(vi.mocked(console.error).mock.calls).toEqual([["phonic_webhook_secret_echo"]]);
  });

  it("a normal webhook, with the keys that are dropped every time, logs nothing and keeps every other word", async () => {
    const body = payload();
    const conversation = body.data.conversation as Record<string, unknown>;
    conversation.template_variables = {};
    (conversation.items as Record<string, unknown>[])[1]!.tool_calls = [{ endpoint_headers: { Authorization: `Bearer ${CREDENTIAL}` } }];
    conversation.summary = SENTENCE;
    expect((await deliver(body)).status).toBe(200);

    delete conversation.template_variables;
    (conversation.items as Record<string, unknown>[])[1]!.tool_calls = [{}];
    expect(rpcs[0]!.args.p_payload).toEqual(body);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("is masked in a conversation we read ourselves before it is queued", async () => {
    const store = supabaseReconcileStore(db as unknown as SupabaseClient);
    await store.enqueueIfAbsent({ dedupeKey: "reconcile.ended:x", eventType: "conversation.reconciled", payload: { summary: `said Bearer ${CREDENTIAL}` }, lane: "reconcile" });
    expect(rpcs[0]!.args.p_payload).toEqual({ summary: "said [removed]" });
    expect(vi.mocked(console.error).mock.calls).toEqual([["phonic_webhook_secret_echo"]]);
  });

  it("leaves long text that only looks close as it is, without stalling", () => {
    const text = `${SENTENCE} Bearer ${" ".repeat(100_000)}${AGENT}.wav ${"Bearer 0123abcd-".repeat(60_000)}`;
    expect(scrubSecrets({ turns: [text, 7, null, true] })).toEqual({ turns: [text, 7, null, true] });
    expect(console.error).not.toHaveBeenCalled();
  });
});
