/**
 * Q42: the OFFICIAL Phonic conversation.analysis and conversation.transferred payloads name no agent or project, only
 * the conversation id. They must reach the tenant of the call row the ended event wrote; before it exists they are
 * retried (never dead-lettered, never given a guessed tenant). Real ingest and process path, official fixtures.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { contractFixture } from "../support/contract-fixture";
import { conversationId, signedHeaders } from "../support/phonic-fixtures";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
let alpha: SyntheticTenant;
let bravo: SyntheticTenant;

type Fixture = { event_type: string; data: { conversation: { id: string; agent?: { id: string }; project?: { id: string } } } };

/** An official payload re-keyed to this test's conversation (and, for the ended event, mapped to a synthetic tenant). */
function official(name: string, conv: string, tenant?: SyntheticTenant): Fixture {
  const payload = contractFixture<Fixture>("phonic", name);
  payload.data.conversation.id = conv;
  if (tenant) {
    payload.data.conversation.agent = { id: tenant.providerAgentId };
    payload.data.conversation.project = { id: tenant.providerProjectId };
  }
  return payload;
}

async function deliver(payload: Fixture) {
  const body = JSON.stringify(payload);
  return ingestPhonicWebhook(body, signedHeaders(body, secret));
}

async function drain() {
  for (let i = 0; i < 10; i += 1) if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) return;
}

const inboxRow = async (type: string, conv: string) =>
  (await db.from("webhook_inbox").select("state, attempts, last_error, tenant_id").eq("dedupe_key", `${type}:${conv}`).single()).data;
const callFor = async (conv: string) =>
  (await db.from("calls").select("tenant_id, agent_id, status, disposition, transferred_to_e164").eq("provider_conversation_id", conv).maybeSingle()).data;
const retryNow = (type: string, conv: string) =>
  db.from("webhook_inbox").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("dedupe_key", `${type}:${conv}`);

beforeAll(async () => {
  alpha = await createTenant(db, "alpha");
  bravo = await createTenant(db, "bravo");
});
afterAll(async () => {
  await deleteTenant(db, alpha.tenantId);
  await deleteTenant(db, bravo.tenantId);
});

describe("agentless official events (Q42)", () => {
  it("after the ended event: processed, on the right tenant and call", async () => {
    const conv = conversationId();
    expect((await deliver(official("webhook-conversation-ended", conv, alpha))).status).toBe(200);
    await drain();
    for (const name of ["webhook-conversation-transferred", "webhook-conversation-analysis"]) {
      expect((await deliver(official(name, conv))).status).toBe(200);
    }
    await drain();

    const ended = await callFor(conv);
    expect(ended).toMatchObject({ tenant_id: alpha.tenantId, agent_id: alpha.agentId, status: "completed", disposition: "transferred", transferred_to_e164: "+15551234567" });
    for (const type of ["conversation.transferred", "conversation.analysis"]) {
      expect(await inboxRow(type, conv)).toMatchObject({ state: "processed", tenant_id: alpha.tenantId });
    }
    const { count } = await db.from("calls").select("id", { count: "exact", head: true }).eq("provider_conversation_id", conv);
    expect(count).toBe(1);
  });

  it("before the ended event: retried, then processed once the ended event lands", async () => {
    const conv = conversationId();
    await deliver(official("webhook-conversation-transferred", conv));
    await drain();
    expect(await inboxRow("conversation.transferred", conv)).toMatchObject({ state: "failed", attempts: 1, last_error: "call_not_yet_known" });
    expect(await callFor(conv)).toBeNull();

    await deliver(official("webhook-conversation-ended", conv, bravo));
    await drain();
    await retryNow("conversation.transferred", conv);
    await drain();

    expect(await inboxRow("conversation.transferred", conv)).toMatchObject({ state: "processed", tenant_id: bravo.tenantId });
    expect(await callFor(conv)).toMatchObject({ tenant_id: bravo.tenantId, status: "completed", transferred_to_e164: "+15551234567" });
  });

  it("a conversation that never gets a call row is retried to the attempt cap, then dead, with no call or tenant guessed", async () => {
    const conv = conversationId();
    await deliver(official("webhook-conversation-analysis", conv));
    await db.from("webhook_inbox").update({ max_attempts: 2 }).eq("dedupe_key", `conversation.analysis:${conv}`);
    await drain();
    expect(await inboxRow("conversation.analysis", conv)).toMatchObject({ state: "failed", attempts: 1 });
    await retryNow("conversation.analysis", conv);
    await drain();
    expect(await inboxRow("conversation.analysis", conv)).toEqual({ state: "dead", attempts: 2, last_error: "call_not_yet_known", tenant_id: null });
    expect(await callFor(conv)).toBeNull();
  });
});
