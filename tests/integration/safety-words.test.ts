/**
 * X6: the ingest safety-word check. Real ingest + process path against the local stack, synthetic transcripts.
 * A call whose caller says a safety word and that the receptionist did not flag becomes urgent (needs you) with ONE owner alert;
 * a replay makes no second alert; an ordinary call and a call the AI already flagged are left as they are.
 * Q117: the emergency tool and the check (or two runs of the check) writing at the same moment leave ONE intent and ONE alert.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { raiseSafetyWordUrgent } from "@/modules/calls/safety-words";
import { needReason } from "@/modules/calls/triage";
import { waitLockWaiters } from "../support/concurrency";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { openOwnerSession, type OwnerSession } from "../support/owner-sql";

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
let t: SyntheticTenant;

beforeAll(async () => {
  t = await createTenant(db, "safety-words");
});
afterAll(async () => {
  await deleteTenant(db, t.tenantId);
});

async function ingestCall(callerSays: string, conv: string = conversationId()) {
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

describe("two writers of one call's urgent flag (Q117)", () => {
  let holder: OwnerSession;
  let probe: OwnerSession;
  let other: SyntheticTenant;
  beforeAll(async () => {
    holder = openOwnerSession();
    probe = openOwnerSession();
    other = await createTenant(db, "safety-words-b");
  });
  afterAll(async () => {
    holder.close();
    probe.close();
    await deleteTenant(db, other.tenantId);
  });

  /** What the emergency tool route does: record the intent, then raise the alert with its own reason. */
  async function tool(conv: string, reason: string, tenantId = t.tenantId) {
    const intent = await db.rpc("urgent_intent_service", { p_tenant_id: tenantId, p_conversation_id: conv, p_reason: reason });
    expect(intent.error).toBeNull();
    const alert = await db.rpc("notify_urgent_call_service", { p_tenant_id: tenantId, p_provider_conversation_id: conv, p_call_id: null, p_reason: reason, p_callback_e164: null });
    expect(alert.error).toBeNull();
  }
  /** The post-call job's check on its own, for a conversation with these caller words. */
  const check = (conv: string, words: string) =>
    raiseSafetyWordUrgent(db, t.tenantId, { providerConversationId: conv, turns: [{ seq: 0, speaker: "caller", text: words }], unread: [] } as never);
  const reasons = async (conv: string) => (await urgentIntents(conv)).map((i) => i.reason).sort();
  const alertReasons = async (conv: string) => (await alerts(conv)).map((a) => a.reason).sort();

  /**
   * Both writers in flight at once: SHARE on the table lets them read and stops them writing until both are waiting, so a
   * "look first, then write" has already looked when either one writes.
   */
  async function together(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    expect((await holder.send("begin; lock table public.conversation_intents in share mode;")).error).toBeNull();
    let a: Promise<unknown> | undefined;
    let b: Promise<unknown> | undefined;
    try {
      a = first();
      expect(await waitLockWaiters(probe, ["urgent_intent"], 1)).toBe(true);
      b = second();
      expect(await waitLockWaiters(probe, ["urgent_intent"], 2)).toBe(true);
    } finally {
      await holder.send("rollback;");
    }
    await Promise.all([a, b]);
  }

  it.each(["the tool writes first", "the job writes first"])("the tool and the job at the same moment, %s: one intent and one alert, the receptionist's", async (order) => {
    const conv = conversationId();
    const byTool = () => tool(conv, "caller_emergency");
    const byJob = () => ingestCall("i think i smell gas in my basement", conv);
    if (order === "the tool writes first") await together(byTool, byJob);
    else await together(byJob, byTool);
    expect(await reasons(conv)).toEqual(["caller_emergency"]);
    expect(await alertReasons(conv)).toEqual(["caller_emergency"]);
    expect((await callRow(conv)).urgency).toBe("urgent");
  });

  it("the tool arriving just after the job has alerted takes that alert over: still one", async () => {
    const conv = await ingestCall("i think i smell gas in my basement");
    await tool(conv, "caller_emergency");
    expect(await reasons(conv)).toEqual(["caller_emergency"]);
    expect(await alertReasons(conv)).toEqual(["caller_emergency"]);
  });

  it("the tool arriving while the job is still raising its alert waits for it, then takes it over", async () => {
    const conv = conversationId();
    const call = await db.from("calls").insert({ tenant_id: t.tenantId, agent_id: t.agentId, provider_conversation_id: conv }).select("id").single();
    expect(call.error).toBeNull();
    await check(conv, "i smell gas");
    // The link step, held before its commit: it has read the check's reason and its alert is not yet visible to anyone else.
    expect((await holder.send(`begin; select public.link_conversation_artifacts_service('${t.tenantId}', '${call.data!.id}');`)).error).toBeNull();
    let byTool: Promise<unknown> | undefined;
    try {
      byTool = tool(conv, "caller_emergency");
      expect(await waitLockWaiters(probe, ["urgent_intent"], 1)).toBe(true);
    } finally {
      await holder.send("commit;");
    }
    await byTool;
    expect(await reasons(conv)).toEqual(["caller_emergency"]);
    expect(await alertReasons(conv)).toEqual(["caller_emergency"]);
  });

  it("two runs of the job hearing different words at the same moment record one intent", async () => {
    const conv = conversationId();
    await together(
      () => check(conv, "i smell gas"),
      () => check(conv, "the carbon monoxide alarm is going off"),
    );
    expect(await urgentIntents(conv)).toHaveLength(1);
  });

  it("a first write that fails does not stop the second", async () => {
    const conv = conversationId();
    expect((await holder.send(`begin; select public.urgent_intent_service('${t.tenantId}', '${conv}', 'caller_emergency');`)).error).toBeNull();
    let second: Promise<unknown> | undefined;
    try {
      second = check(conv, "i smell gas");
      expect(await waitLockWaiters(probe, ["urgent_intent"], 1)).toBe(true);
    } finally {
      await holder.send("rollback;");
    }
    await second;
    expect(await reasons(conv)).toEqual(["gas_smell"]);
  });

  it("another business is not touched, even under the same conversation id", async () => {
    const conv = await ingestCall("i smell gas");
    await tool(conv, "carbon_monoxide", other.tenantId);
    expect(await reasons(conv)).toEqual(["gas_smell"]);
    expect(await alertReasons(conv)).toEqual(["gas_smell"]);
    const theirs = await db.from("conversation_intents").select("reason").eq("tenant_id", other.tenantId).eq("provider_conversation_id", conv);
    expect(theirs.data).toEqual([{ reason: "carbon_monoxide" }]);
  });
});
