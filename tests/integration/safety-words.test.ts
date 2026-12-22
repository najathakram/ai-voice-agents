/**
 * X6: the ingest safety-word check. Real ingest + process path against the local stack, synthetic transcripts.
 * A call whose caller says a safety word and that the receptionist did not flag becomes urgent (needs you) with ONE owner alert;
 * a replay makes no second alert; an ordinary call and a call the AI already flagged are left as they are.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { needReason } from "@/modules/calls/triage";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
let t: SyntheticTenant;

beforeAll(async () => {
  t = await createTenant(db, "safety-words");
});
afterAll(async () => {
  await deleteTenant(db, t.tenantId);
});

async function ingestCall(callerSays: string) {
  const conv = conversationId();
  const payload = endedPayload({ conversationId: conv, agentId: t.providerAgentId, projectId: t.providerProjectId });
  payload.data.conversation.items[1]!.live_transcript = callerSays;
  delete (payload.data.conversation.items[1] as { post_call_transcript?: string }).post_call_transcript;
  const body = JSON.stringify(payload);
  await ingestPhonicWebhook(body, signedHeaders(body, secret));
  await drain();
  return conv;
}
async function drain() {
  for (let i = 0; i < 10; i += 1) if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) return;
}
const callRow = async (conv: string) =>
  (await db.from("calls").select("id, status, disposition, follow_up_status, urgency").eq("tenant_id", t.tenantId).eq("provider_conversation_id", conv).single()).data!;
const alerts = async (conv: string) =>
  (await db.from("notification_events").select("id, reason").eq("tenant_id", t.tenantId).eq("kind", "urgent_call").like("dedupe_key", `urgent:${conv}:%`)).data!;
const urgentIntents = async (conv: string) =>
  (await db.from("conversation_intents").select("reason").eq("tenant_id", t.tenantId).eq("provider_conversation_id", conv).eq("kind", "urgent")).data!;

describe("safety-word check at ingest", () => {
  it("a gas smell the AI did not flag becomes urgent with one alert, and a replay adds none", async () => {
    const conv = await ingestCall("hi i think i smell gas in my basement");
    const call = await callRow(conv);
    expect(call.urgency).toBe("urgent");
    expect(needReason({ status: call.status, disposition: call.disposition, followUpStatus: call.follow_up_status, urgency: call.urgency } as never)).toBe("urgent");
    expect(await alerts(conv)).toEqual([expect.objectContaining({ reason: "gas_smell" })]);

    const requeue = await db.from("webhook_inbox").update({ state: "pending", attempts: 0, next_attempt_at: new Date(Date.now() - 1000).toISOString(), locked_until: null, claim_token: null }).eq("dedupe_key", `conversation.ended:${conv}`).select("id");
    expect(requeue.data).toHaveLength(1);
    await drain();
    expect(await alerts(conv)).toHaveLength(1);
    expect(await urgentIntents(conv)).toHaveLength(1);
  });

  it("an ordinary call is untouched", async () => {
    const conv = await ingestCall("hi, what are your hours on saturday and do you service the north side");
    expect((await callRow(conv)).urgency).toBe("normal");
    expect(await alerts(conv)).toHaveLength(0);
    expect(await urgentIntents(conv)).toHaveLength(0);
  });

  it("a call the AI already flagged gets no second reason or second alert", async () => {
    const conv = conversationId();
    // The emergency tool's own intent exists before the call ends.
    const flagged = await db.rpc("urgent_intent_service", { p_tenant_id: t.tenantId, p_conversation_id: conv, p_reason: "caller_emergency" });
    expect(flagged.data).toBe(true);
    const payload = endedPayload({ conversationId: conv, agentId: t.providerAgentId, projectId: t.providerProjectId });
    payload.data.conversation.items[1]!.live_transcript = "there is a gas leak and flooding";
    delete (payload.data.conversation.items[1] as { post_call_transcript?: string }).post_call_transcript;
    const body = JSON.stringify(payload);
    await ingestPhonicWebhook(body, signedHeaders(body, secret));
    await drain();
    expect((await callRow(conv)).urgency).toBe("urgent");
    expect((await urgentIntents(conv)).map((i) => i.reason)).toEqual(["caller_emergency"]);
    expect((await alerts(conv)).map((a) => a.reason)).toEqual(["caller_emergency"]);
  });
});
