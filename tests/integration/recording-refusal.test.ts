/**
 * Q88: a caller's no to the recording. The real tool route, the real webhook ingest and the recording job against the
 * local database. Synthetic tenants, numbers and words only. L-008: only this file's own rows are asserted on.
 */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildReconciledPayload, RECONCILED_EVENT_TYPE } from "@/integrations/phonic/reconciled";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { supabaseReconcileStore } from "@/modules/calls/reconcile";
import { createCopyDeps, phonicAudioSource, runRecordingCopyBatch } from "@/modules/calls/recording-copy";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { HOLDING_GREETING } from "@/modules/receptionist/holding-lines";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { createServiceClient } from "@/server/supabase-admin";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { FakePhonic, fakeConversation } from "../support/fake-phonic";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";

/** How many of the next refusal saves the database is made to reject (an empty conversation id), and one other call to fail once. */
const broken = vi.hoisted(() => ({ saves: 0, once: "" }));
vi.mock("@/server/supabase-admin", async (original) => {
  const real = await original<typeof import("@/server/supabase-admin")>();
  return {
    createServiceClient: () => {
      const client = real.createServiceClient();
      const rpc = client.rpc.bind(client);
      client.rpc = ((fn: string, args: Record<string, unknown>) => {
        if (fn === broken.once) {
          broken.once = "";
          return Promise.resolve({ data: null, error: { code: "XX000" } });
        }
        return rpc(fn, fn === "recording_refuse_service" && broken.saves-- > 0 ? { ...args, p_conversation_id: "" } : args);
      }) as typeof client.rpc;
      return client;
    },
  };
});

const { POST: decline } = await import("@/app/api/tools/decline_recording/route");
const { POST: lead } = await import("@/app/api/tools/lead/route");
const { POST: emergency } = await import("@/app/api/tools/emergency/route");

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
/** Words only the transcript and the model summary hold: they must be nowhere afterwards. */
const SAID = "zebra-umbrella synthetic words";

interface Org {
  tenant: SyntheticTenant;
  toolSecret: string;
  userId: string;
  owner: Awaited<ReturnType<typeof createMemberSession>>["client"];
}

let alpha: Org;
let bravo: Org;
/** Its own business, because a test lapses it. */
let lapsing: Org;
/** Its own business, because its owner deletes customers. */
let forgetful: Org;

async function makeOrg(label: string): Promise<Org> {
  const tenant = await createTenant(db, label);
  const { userId, client: owner } = await createMemberSession(db, tenant.tenantId, "owner");
  const toolSecret = randomBytes(24).toString("base64url");
  const { error } = await db.rpc(SERVICE_RPC.toolCredentialRotate, {
    p_tenant_id: tenant.tenantId,
    p_agent_id: tenant.agentId,
    p_secret_hash: createHash("sha256").update(toolSecret).digest("hex"),
    p_actor: userId,
  });
  if (error) throw error;
  return { tenant, toolSecret, userId, owner };
}

async function tool(handler: (r: Request) => Promise<Response>, org: Org, conv: string, params: Record<string, unknown> = {}, from = "+15550100001") {
  const res = await handler(
    new Request("http://localhost/api/tools/x", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${org.tenant.agentId}.${org.toolSecret}` },
      body: JSON.stringify({ lang: "en", ...params, call_info: { conversation_id: conv, from_phone_number: from } }),
    }),
  );
  return (await res.json()) as { status: string; say: string };
}

async function drain(processor = db) {
  for (let i = 0; i < 10; i += 1) {
    if ((await processInboxBatch({ batch: 50 }, processor)).claimed === 0) return;
  }
}

type Items = Record<string, unknown>[];
/** The caller's turn in both the webhook fixture and the reconciled one. */
const says = (words: string) => (items: Items) => void (items[1]!.post_call_transcript = `${words} ${SAID}`);
/** The caller's turn under a speaker name we do not read. */
const otherSpeaker = (words: string) => (items: Items) => void Object.assign(items[1]!, { role: "caller", post_call_transcript: `${words} ${SAID}` });
const declineListed = (items: Items) => void (items[0]!.tool_calls = [{ tool: { id: "t1", name: "decline_recording_0a1b2c3d4e5f" }, response_status_code: 500 }]);

/** The receptionist's own greeting unless `greeting` says otherwise: only HOLDING_GREETING is a holding-line call. */
async function ended(org: Org, conv: string, edit: (items: Items) => void = () => undefined, processor = db, greeting = "Thanks for calling. This call is recorded.") {
  const payload = endedPayload({ conversationId: conv, agentId: org.tenant.providerAgentId, projectId: org.tenant.providerProjectId, greeting });
  payload.data.conversation.summary = `SYNTHETIC summary: ${SAID}`;
  payload.data.conversation.items[1]!.post_call_transcript = SAID;
  edit(payload.data.conversation.items as unknown as Items);
  const body = JSON.stringify(payload);
  expect((await ingestPhonicWebhook(body, signedHeaders(body, secret))).status).toBe(200);
  await drain(processor);
}

const holdingLine = (org: Org, conv: string) => ended(org, conv, undefined, db, HOLDING_GREETING);

async function analysis(conv: string) {
  const body = JSON.stringify({ event_type: "conversation.analysis", created_at: new Date().toISOString(), data: { conversation: { id: conv }, call_info: null } });
  expect((await ingestPhonicWebhook(body, signedHeaders(body, secret))).status).toBe(200);
}

/** Refused on the record, nothing the caller said kept, and one delete job for the provider. */
async function expectDropped(org: Org, conv: string) {
  const call = await callOf(conv);
  expect(call).toMatchObject({ consent_state: "refused", recording_state: "withheld", audio_object_key: null, summary: null });
  expect(await turnsOf(call!.id)).toEqual([]);
  expect(await everywhere(org, conv)).not.toContain("zebra-umbrella");
  const { data: jobs } = await db.from("webhook_inbox").select("dedupe_key").like("dedupe_key", `recording.%:${conv}`);
  expect(jobs).toEqual([{ dedupe_key: `recording.forget:${conv}` }]);
}

const callOf = async (conv: string) => (await db.from("calls").select("*").eq("provider_conversation_id", conv).maybeSingle()).data;
const turnsOf = async (callId: string) => (await db.from("transcript_turns").select("text").eq("call_id", callId)).data ?? [];

/** Every place a word the caller said could have been kept for this business and conversation. The text is scoped to this call: other tests keep theirs. */
async function everywhere(org: Org, conv: string): Promise<string> {
  const t = org.tenant.tenantId;
  const calls = await db.from("calls").select("*").eq("tenant_id", t).eq("provider_conversation_id", conv);
  const rows = await Promise.all([
    calls,
    db.from("transcript_turns").select("*").eq("tenant_id", t).in("call_id", (calls.data ?? []).map((c) => c.id as string)),
    db.from("webhook_inbox").select("*").like("dedupe_key", `%${conv}`),
    db.from("conversation_intents").select("*").eq("tenant_id", t),
    db.from("tool_calls").select("*").eq("tenant_id", t),
    db.from("notification_events").select("*").eq("tenant_id", t),
    db.from("leads").select("*").eq("tenant_id", t),
    db.from("contacts").select("*").eq("tenant_id", t),
    db.from("audit_log").select("*").eq("tenant_id", t),
  ]);
  for (const r of rows) expect(r.error).toBeNull();
  return JSON.stringify(rows.map((r) => r.data));
}

beforeAll(async () => {
  alpha = await makeOrg("q88-alpha");
  bravo = await makeOrg("q88-bravo");
  lapsing = await makeOrg("q88-lapsing");
  forgetful = await makeOrg("q135-forgetful");
});

afterAll(async () => {
  for (const org of [alpha, bravo, lapsing, forgetful]) {
    if (!org) continue;
    await db.from("billing_alerts").delete().eq("tenant_id", org.tenant.tenantId);
    await deleteTenant(db, org.tenant.tenantId);
    await db.auth.admin.deleteUser(org.userId);
  }
});

describe("Q88 refusal to be recorded", () => {
  it("before the calls row exists: the call lands refused, with no transcript, summary or audio anywhere", async () => {
    const conv = conversationId();
    expect(await tool(decline, alpha, conv)).toMatchObject({ status: "ok", say: FIXED_LINES.recording_declined.en });
    expect(await callOf(conv)).toBeNull();
    await ended(alpha, conv);

    const call = await callOf(conv);
    expect(call).toMatchObject({ consent_state: "refused", recording_state: "withheld", audio_object_key: null, summary: null, has_full_snapshot: true, status: "completed" });
    expect(call!.duration_seconds).toBeGreaterThan(0);
    expect(await turnsOf(call!.id)).toEqual([]);
    expect(await everywhere(alpha, conv)).not.toContain("zebra-umbrella");
  });

  it("the audio is never copied, and the conversation is deleted at the provider", async () => {
    const conv = conversationId();
    await tool(decline, alpha, conv);
    await ended(alpha, conv);
    const call = await callOf(conv);
    const { data: copy } = await db.from("webhook_inbox").select("id").eq("dedupe_key", `recording.copy:${conv}`);
    expect(copy).toEqual([]);

    const phonic = new FakePhonic().add(fakeConversation({ id: conv, agentId: alpha.tenant.providerAgentId, projectId: alpha.tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000) }));
    const deps = createCopyDeps(db, phonicAudioSource(phonic));
    for (let i = 0; i < 500; i += 1) {
      const r = await runRecordingCopyBatch(db, deps, { leaseSeconds: 330 });
      const { data: job } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `recording.forget:${conv}`).single();
      if (job?.state === "processed" || r.claimed === 0) break;
    }
    expect(phonic.getCount(conv)).toBe(0);
    expect(phonic.calls.filter((c) => c.op === "delete" && c.id === conv)).toHaveLength(1);
    const { data: objects } = await db.storage.from("recordings").list(`${alpha.tenant.tenantId}/${call!.id}`);
    expect(objects).toEqual([]);
  });

  it("a replay, of the tool and of the webhook, changes nothing and never brings the text back", async () => {
    const conv = conversationId();
    const first = await tool(decline, alpha, conv);
    expect(await tool(decline, alpha, conv)).toEqual(first);
    await ended(alpha, conv);
    await ended(alpha, conv);
    const { data: intents } = await db.from("conversation_intents").select("id").eq("provider_conversation_id", conv).eq("kind", "recording_refused");
    expect(intents).toHaveLength(1);
    // A later full snapshot written straight through (the reconcile path): the database itself keeps the no.
    const call = await callOf(conv);
    const { error } = await db.rpc("apply_call_snapshot", {
      p_tenant_id: alpha.tenant.tenantId, p_agent_id: alpha.tenant.agentId, p_provider_conversation_id: conv,
      p_call: { status: "completed", summary: SAID, recording_state: "pending" },
      p_turns: [{ seq: 0, speaker: "caller", text: SAID }], p_full: true, p_event_at: new Date().toISOString(),
    });
    expect(error).toBeNull();
    expect(await callOf(conv)).toMatchObject({ consent_state: "refused", recording_state: "withheld", summary: null });
    expect(await turnsOf(call!.id)).toEqual([]);
  });

  it("refused is final, and a refusal that arrives after the record removes what was written", async () => {
    const conv = conversationId();
    await ended(alpha, conv);
    const call = await callOf(conv);
    expect((await turnsOf(call!.id)).length).toBeGreaterThan(0);
    await tool(decline, alpha, conv);
    await db.from("calls").update({ consent_state: "granted" }).eq("id", call!.id);
    await db.from("calls").update({ consent_state: "unknown" }).eq("id", call!.id);
    expect(await callOf(conv)).toMatchObject({ consent_state: "refused", summary: null, recording_state: "withheld" });
    expect(await turnsOf(call!.id)).toEqual([]);
  });

  it("the job and the callback the business needs are kept, and an emergency on the same call still alerts", async () => {
    const conv = conversationId();
    expect((await tool(lead, alpha, conv, { caller_name: "Synthetic Sam", scope: "SYNTHETIC roof leak" })).status).toBe("ok");
    await tool(decline, alpha, conv);
    await tool(emergency, alpha, conv, { kind: "gas" });
    await ended(alpha, conv);
    const call = await callOf(conv);
    expect(call).toMatchObject({ consent_state: "refused", urgency: "urgent", disposition: "lead_captured" });
    const { data: job } = await db.from("leads").select("scope").eq("source_conversation_id", conv).single();
    expect(job).toEqual({ scope: "SYNTHETIC roof leak" });
    const { data: alerts } = await db.from("notification_events").select("id").eq("tenant_id", alpha.tenant.tenantId).eq("kind", "urgent_call");
    expect(alerts!.length).toBeGreaterThan(0);
  });

  it.each([
    ["through the tool", "link_call_contact", true],
    ["in words", "link_call_contact", false],
    ["through the tool", "urgent_intent_check_service", true],
    ["in words", "urgent_intent_check_service", false],
  ])("a gas smell and a refusal %s, the job failing once at %s: one urgent alert, nothing said is kept, the delete is queued", async (_label, failing, viaTool) => {
    const conv = conversationId();
    if (viaTool) await tool(decline, alpha, conv);
    const row = () => db.from("webhook_inbox").select("state").eq("dedupe_key", `conversation.ended:${conv}`).single();
    const alerts = async () =>
      (await db.from("notification_events").select("reason").eq("tenant_id", alpha.tenant.tenantId).eq("provider_conversation_id", conv).eq("kind", "urgent_call")).data;

    broken.once = failing;
    await ended(alpha, conv, says(viaTool ? "I smell gas in my basement." : "I smell gas in my basement. Please don't record me."), createServiceClient());
    expect((await row()).data).toEqual({ state: "failed" });
    // The transcript is already gone when the job runs again. Failing after the alert it exists, failing before it does not yet.
    expect(await turnsOf((await callOf(conv))!.id)).toEqual([]);
    expect(await alerts()).toEqual(failing === "link_call_contact" ? [{ reason: "gas_smell" }] : []);

    await db.from("webhook_inbox").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("dedupe_key", `conversation.ended:${conv}`);
    await drain(createServiceClient());
    expect((await row()).data).toEqual({ state: "processed" });
    expect(await alerts()).toEqual([{ reason: "gas_smell" }]);
    expect(await callOf(conv)).toMatchObject({ urgency: "urgent" });
    await expectDropped(alpha, conv);
  });

  it("a save that fails raises exactly one staff alert and claims nothing; the retry sets refused", async () => {
    const conv = conversationId();
    const alerts = async () =>
      (await db.from("billing_alerts").select("kind, dedupe_key").eq("tenant_id", alpha.tenant.tenantId).eq("kind", "recording_refusal_not_saved")).data;
    broken.saves = 1;
    expect(await tool(decline, alpha, conv)).toMatchObject({ status: "error", say: FIXED_LINES.error.en });
    const one = [{ kind: "recording_refusal_not_saved", dedupe_key: `recording_refusal_not_saved:${alpha.tenant.tenantId}:${conv}` }];
    await vi.waitFor(async () => expect(await alerts()).toEqual(one));
    expect(await tool(decline, alpha, conv)).toMatchObject({ status: "ok", say: FIXED_LINES.recording_declined.en });
    await ended(alpha, conv);
    expect(await callOf(conv)).toMatchObject({ consent_state: "refused" });
    expect(await alerts()).toEqual(one);
  });

  it("the tool's save failed: the ended webhook lists the call and the refusal is kept", async () => {
    const conv = conversationId();
    broken.saves = 1;
    expect((await tool(decline, alpha, conv)).status).toBe("error");
    await ended(alpha, conv, declineListed);
    await expectDropped(alpha, conv);
  });

  it("no tool call, the caller said don't record me: the refusal is kept", async () => {
    const conv = conversationId();
    await ended(alpha, conv, says("Please don't record me."));
    await expectDropped(alpha, conv);
  });

  it("no tool call and no refusal: everything is kept", async () => {
    const conv = conversationId();
    await ended(alpha, conv, says("I don't mind being recorded."));
    const call = await callOf(conv);
    expect(call).toMatchObject({ consent_state: "unknown", recording_state: "pending" });
    expect(call!.summary).toContain("zebra-umbrella");
    expect((await turnsOf(call!.id)).map((t) => t.text).join(" ")).toContain("zebra-umbrella");
  });

  it("the refusal cannot be saved during ingest: nothing is stored, the row is retried and ends refused", async () => {
    const conv = conversationId();
    broken.saves = 1;
    await ended(alpha, conv, says("Please don't record me."), createServiceClient());
    expect(await callOf(conv)).toBeNull();
    const row = () => db.from("webhook_inbox").select("state").eq("dedupe_key", `conversation.ended:${conv}`).single();
    expect((await row()).data).toEqual({ state: "failed" });
    await db.from("webhook_inbox").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("dedupe_key", `conversation.ended:${conv}`);
    await drain();
    await expectDropped(alpha, conv);
  });

  it.each([
    ["the caller's words", says("Please don't record me.")],
    ["the listed tool call", declineListed],
    ["a line with another speaker name", (items: Items) => otherSpeaker("Please don't record me.")(items)],
  ])("a reconciled conversation, %s: the refusal is kept", async (_label, edit) => {
    const conv = conversationId();
    const conversation = fakeConversation({ id: conv, agentId: alpha.tenant.providerAgentId, projectId: alpha.tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000) });
    conversation.summary = `SYNTHETIC summary: ${SAID}`;
    (conversation.items as unknown as Items)[1]!.post_call_transcript = SAID;
    edit(conversation.items as unknown as Items);
    const { error } = await db.rpc("inbox_enqueue_if_absent", {
      p_provider: "phonic", p_dedupe_key: `${RECONCILED_EVENT_TYPE}:${conv}`, p_delivery_id: null,
      p_event_type: RECONCILED_EVENT_TYPE, p_payload: buildReconciledPayload(conversation), p_lane: "reconcile",
    });
    expect(error).toBeNull();
    await drain();
    await expectDropped(alpha, conv);
  });

  it("a no to recording on a line with another speaker name: the refusal is kept and nothing said is stored", async () => {
    const conv = conversationId();
    await ended(alpha, conv, otherSpeaker("Please don't record me."));
    await expectDropped(alpha, conv);
  });

  it("a danger word on such a line marks the call urgent, and two such calls on a day raise one staff alert", async () => {
    const key = `phonic_lines_unread:${new Date().toISOString().slice(0, 10)}`;
    const [first, second] = [conversationId(), conversationId()];
    await ended(alpha, first, otherSpeaker("I smell gas in my basement."));
    await ended(alpha, second, otherSpeaker("Hello there."));
    const call = await callOf(first);
    expect(call).toMatchObject({ urgency: "urgent", consent_state: "unknown" });
    expect(JSON.stringify(await turnsOf(call!.id))).not.toContain("zebra-umbrella");
    const { data } = await db.from("billing_alerts").select("tenant_id, kind").eq("dedupe_key", key);
    expect(data).toEqual([{ tenant_id: null, kind: "billing_attention" }]);
  });

  it("odd numbers and times on a line or on the call keep the call and the words", async () => {
    const conv = conversationId();
    await ended(alpha, conv, (items) => void Object.assign(items[1]!, { item_idx: -1, started_at: 12345, duration_ms: -5 }));
    const call = await callOf(conv);
    expect(call).toMatchObject({ status: "completed" });
    expect((await turnsOf(call!.id)).map((t) => t.text).join(" ")).toContain("zebra-umbrella");
  });

  it("a webhook with a malformed tool_calls value is still stored", async () => {
    const conv = conversationId();
    await ended(alpha, conv, (items) => void (items[0]!.tool_calls = "not-a-list"));
    expect(await callOf(conv)).toMatchObject({ consent_state: "unknown", status: "completed" });
  });

  it("two refusals at once: one marker, one audit row, both answered", async () => {
    const conv = conversationId();
    const [one, two] = await Promise.all([tool(decline, alpha, conv), tool(decline, alpha, conv, { request_key: "second" })]);
    expect([one.status, two.status]).toEqual(["ok", "ok"]);
    const { data: intents } = await db.from("conversation_intents").select("id").eq("provider_conversation_id", conv).eq("kind", "recording_refused");
    expect(intents).toHaveLength(1);
    const { data: audit } = await db.from("audit_log").select("metadata").eq("action", "call.recording_refused").eq("resource_id", intents![0]!.id as string);
    expect(audit).toEqual([{ metadata: { source: "tool" } }]);
  });

  it("a refusal after the audio was copied: the file is removed and the provider delete runs", async () => {
    const conv = conversationId();
    await ended(alpha, conv);
    const call = await callOf(conv);
    const folder = `${alpha.tenant.tenantId}/${call!.id}`;
    const key = `${folder}/audio.wav`;
    expect((await db.storage.from("recordings").upload(key, new Blob(["RIFFsynthetic"], { type: "audio/wav" }), { contentType: "audio/wav" })).error).toBeNull();
    const stored = await db.rpc("call_recording_stored_service", { p_tenant_id: alpha.tenant.tenantId, p_call_id: call!.id as string, p_key: key });
    expect(stored.data).toBe("stored");

    await tool(decline, alpha, conv);
    expect(await callOf(conv)).toMatchObject({ recording_state: "withheld", audio_object_key: null });
    const phonic = new FakePhonic().add(fakeConversation({ id: conv, agentId: alpha.tenant.providerAgentId, projectId: alpha.tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000) }));
    const deps = createCopyDeps(db, phonicAudioSource(phonic));
    for (let i = 0; i < 500; i += 1) {
      const r = await runRecordingCopyBatch(db, deps, { leaseSeconds: 330 });
      const { data: job } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `recording.forget:${conv}`).single();
      if (job?.state === "processed" || r.claimed === 0) break;
    }
    expect((await db.storage.from("recordings").list(folder)).data).toEqual([]);
    expect(phonic.getCount(conv)).toBe(0);
    expect(phonic.calls.filter((c) => c.op === "delete" && c.id === conv)).toHaveLength(1);
  });

  it("refused through the tool, then the business lapses before the webhook: still refused, and the delete is queued", async () => {
    const conv = conversationId();
    expect((await tool(decline, lapsing, conv)).status).toBe("ok");
    const t = lapsing.tenant.tenantId;
    const customer = await db.from("billing_customers").insert({ tenant_id: t, stripe_customer_id: `cus_q88${randomBytes(6).toString("hex")}` }).select("id").single();
    expect(customer.error).toBeNull();
    const sub = await db.from("billing_subscriptions").insert({
      tenant_id: t, customer_id: customer.data!.id, stripe_subscription_id: `sub_q88${randomBytes(6).toString("hex")}`,
      plan_code: "standard", status: "canceled", stripe_updated_at: new Date().toISOString(),
    });
    expect(sub.error).toBeNull();

    // The lapse is real: a holding-line call of this business is only counted, also when its analysis event came first.
    const other = conversationId();
    await analysis(other);
    await holdingLine(lapsing, other);
    expect(await callOf(other)).toBeNull();
    const early = await db.from("webhook_inbox").select("state").eq("dedupe_key", `conversation.analysis:${other}`);
    expect(early.data).toEqual([{ state: "processed" }]);

    // A call the receptionist answered and that only arrives now is stored, and nothing is asked of Phonic for it.
    const late = conversationId();
    await ended(lapsing, late);
    expect(await callOf(late)).toMatchObject({ tenant_id: t, consent_state: "unknown", status: "completed" });
    const saidNo = conversationId();
    await ended(lapsing, saidNo, says("Please don't record me."));
    await expectDropped(lapsing, saidNo);

    await ended(lapsing, conv);
    await expectDropped(lapsing, conv);
    const { data: held } = await db.from("service_held_calls").select("provider_conversation_id").eq("tenant_id", t);
    expect(held).toEqual([{ provider_conversation_id: other }]);

    // Q124: Phonic is asked to delete the counted call, once however often it is delivered, and never a stored one.
    await holdingLine(lapsing, other);
    const job = (id: string) => db.from("webhook_inbox").select("state, attempts, max_attempts, payload").eq("dedupe_key", `recording.unkept:${id}`);
    expect((await job(other)).data).toEqual([
      { state: "pending", attempts: 0, max_attempts: 50, payload: { tenant_id: t, conversation_id: other, forget: true } },
    ]);
    for (const id of [conv, late, saidNo]) expect((await job(id)).data).toEqual([]);

    const phonic = new FakePhonic();
    for (const id of [conv, other]) {
      phonic.add(fakeConversation({ id, agentId: lapsing.tenant.providerAgentId, projectId: lapsing.tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000) }));
    }
    const due = (id: string) => db.from("webhook_inbox").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("dedupe_key", `recording.unkept:${id}`);
    const runUntil = async (id: string) => {
      for (let i = 0; i < 500; i += 1) {
        const r = await runRecordingCopyBatch(db, createCopyDeps(db, phonicAudioSource(phonic)), { leaseSeconds: 330 });
        const state = (await job(id)).data![0]!.state;
        if (state !== "pending" || r.claimed === 0) return state;
      }
      return "not_run";
    };
    await due(other);
    expect(await runUntil(other)).toBe("processed");
    expect(phonic.calls.filter((c) => c.op === "delete" && c.id === other)).toHaveLength(1);

    // A call that is stored but also counted (two deliveries at once, the business lapsing between them) stays at Phonic.
    const stored = conversationId();
    await ended(alpha, stored);
    phonic.add(fakeConversation({ id: stored, agentId: alpha.tenant.providerAgentId, projectId: alpha.tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000) }));
    expect((await db.from("service_held_calls").insert({ tenant_id: alpha.tenant.tenantId, provider_conversation_id: stored })).error).toBeNull();
    await holdingLine(alpha, stored);
    await due(stored);
    expect(await runUntil(stored)).toBe("processed");
    expect(phonic.calls.filter((c) => c.op === "delete" && c.id === stored)).toEqual([]);

    // Counted, with an ended row still in the queue and no call row: left alone, to be tried again.
    const unclear = conversationId();
    await holdingLine(lapsing, unclear);
    await db.from("webhook_inbox").insert({ provider: "phonic", dedupe_key: `conversation.ended:${unclear}`, event_type: "conversation.ended", payload: {}, state: "dead" });
    await due(unclear);
    expect(await runUntil(unclear)).toBe("failed");
    expect(phonic.calls.filter((c) => c.op === "delete" && c.id === unclear)).toEqual([]);
    await db.from("webhook_inbox").delete().like("dedupe_key", `%${unclear}`);
  });

  it("another business cannot set it", async () => {
    const conv = conversationId();
    await tool(decline, bravo, conv);
    await ended(alpha, conv);
    const call = await callOf(conv);
    expect(call).toMatchObject({ tenant_id: alpha.tenant.tenantId, consent_state: "unknown", recording_state: "pending" });
    await tool(decline, bravo, conv, { request_key: "again" });
    expect((await turnsOf(call!.id)).length).toBeGreaterThan(0);
    // And a signed-in member of any business cannot call the database function.
    const { client, userId } = await createMemberSession(db, bravo.tenant.tenantId, "owner");
    const { error } = await client.rpc(SERVICE_RPC.recordingRefuse, { p_tenant_id: alpha.tenant.tenantId, p_conversation_id: conv });
    expect(error).not.toBeNull();
    await db.auth.admin.deleteUser(userId);
  });
});

describe("Q137: a holding-line call of a business in service", () => {
  /** Synthetic: danger words and the marker, on the holding line. */
  const GAS = "I smell gas in my basement.";
  const jobsOf = async (conv: string) => (await db.from("webhook_inbox").select("dedupe_key, max_attempts, payload").like("dedupe_key", `recording.%:${conv}`)).data;

  /** The row stays with its number and its flag; its words are nowhere, no refusal is claimed, and one delete is queued. */
  async function expectBare(conv: string) {
    const call = await callOf(conv);
    expect(call).toMatchObject({ tenant_id: alpha.tenant.tenantId, caller_e164: "+15550100001", consent_state: "unknown", recording_state: "none", summary: null, urgency: "urgent", has_full_snapshot: true });
    expect(call!.started_at).not.toBeNull();
    expect(await turnsOf(call!.id)).toEqual([]);
    expect(await everywhere(alpha, conv)).not.toContain("zebra-umbrella");
    expect(await jobsOf(conv)).toEqual([
      { dedupe_key: `recording.forget:${conv}`, max_attempts: 50, payload: { tenant_id: alpha.tenant.tenantId, conversation_id: conv, forget: true, call_id: call!.id } },
    ]);
    expect((await db.from("service_held_calls").select("tenant_id").eq("provider_conversation_id", conv)).data).toEqual([]);
    expect((await db.from("conversation_intents").select("kind").eq("provider_conversation_id", conv)).data).toEqual([{ kind: "urgent" }]);
  }

  it("a holding-line call of a business in service: the row stays, its words do not", async () => {
    const conv = conversationId();
    await ended(alpha, conv, says(GAS), db, HOLDING_GREETING);
    await expectBare(conv);

    // Its delete job, without waiting out the delay: one delete at the provider, and the row is still there.
    await db.from("webhook_inbox").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("dedupe_key", `recording.forget:${conv}`);
    const phonic = new FakePhonic().add(fakeConversation({ id: conv, agentId: alpha.tenant.providerAgentId, projectId: alpha.tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000) }));
    const deps = createCopyDeps(db, phonicAudioSource(phonic));
    for (let i = 0; i < 500; i += 1) {
      const r = await runRecordingCopyBatch(db, deps, { leaseSeconds: 330 });
      const { data: job } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `recording.forget:${conv}`).single();
      if (job?.state === "processed" || r.claimed === 0) break;
    }
    expect(phonic.calls.filter((c) => c.op === "delete" && c.id === conv)).toHaveLength(1);
    expect(await callOf(conv)).toMatchObject({ caller_e164: "+15550100001", consent_state: "unknown", recording_state: "none" });
  });

  it("the same call through reconciliation, before or after the webhook, gives the same result", async () => {
    const [alone, both] = [conversationId(), conversationId()];
    await ended(alpha, both, says(GAS), db, HOLDING_GREETING);
    for (const conv of [alone, both]) {
      const conversation = fakeConversation({ id: conv, agentId: alpha.tenant.providerAgentId, projectId: alpha.tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000), greeting: HOLDING_GREETING });
      conversation.summary = `SYNTHETIC summary: ${SAID}`;
      says(GAS)(conversation.items as unknown as Items);
      expect(await supabaseReconcileStore(db).enqueueIfAbsent({ dedupeKey: `reconcile.ended:${conv}`, eventType: RECONCILED_EVENT_TYPE, payload: buildReconciledPayload(conversation), lane: "reconcile" })).toBe("inserted");
    }
    await drain();
    await expectBare(alone);
    await expectBare(both);
  });

  it("the caller also says no, at once or on a later reading: refused, and still one delete job", async () => {
    const [atOnce, later] = [conversationId(), conversationId()];
    await ended(alpha, atOnce, says("Please don't record me."), db, HOLDING_GREETING);
    await expectDropped(alpha, atOnce);
    await ended(alpha, later, undefined, db, HOLDING_GREETING);
    await supabaseReconcileStore(db).saveRefusal(later, alpha.tenant.providerAgentId, "words");
    await expectDropped(alpha, later);
  });
});

describe("Q135: the customer is deleted before the refused call is processed", () => {
  const NO = "Please don't record me.";

  /** A job taken during the call gives it a customer, whom the owner then deletes (with any refusal the tool saved). */
  async function deletedMidway(conv: string) {
    const phone = `+1555013${String(1000 + (randomBytes(2).readUInt16BE(0) % 9000))}`;
    expect((await tool(lead, forgetful, conv, { caller_name: "Synthetic Del", scope: "SYNTHETIC gutters" }, phone)).status).toBe("ok");
    const { data: job } = await db.from("leads").select("contact_id").eq("source_conversation_id", conv).single();
    const gone = await forgetful.owner.rpc("contact_delete_records", { p_tenant_id: forgetful.tenant.tenantId, p_contact_id: job!.contact_id as string });
    expect(gone.error).toBeNull();
    expect(gone.data).not.toBeNull();
    const { data: kept } = await db.from("conversation_intents").select("id").eq("provider_conversation_id", conv);
    expect(kept).toEqual([]);
  }
  const jobsOf = async (conv: string) => (await db.from("webhook_inbox").select("dedupe_key, state, payload").eq("lane", "job").like("dedupe_key", `recording.%:${conv}`)).data ?? [];

  /** Runs the recording job until this delete is settled, without waiting out its delay. */
  async function deleteAtPhonic(conv: string) {
    const key = `recording.unkept:${conv}`;
    await db.from("webhook_inbox").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("dedupe_key", key);
    const phonic = new FakePhonic().add(fakeConversation({ id: conv, agentId: forgetful.tenant.providerAgentId, projectId: forgetful.tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000) }));
    const deps = createCopyDeps(db, phonicAudioSource(phonic));
    for (let i = 0; i < 500; i += 1) {
      const r = await runRecordingCopyBatch(db, deps, { leaseSeconds: 330 });
      const { data: job } = await db.from("webhook_inbox").select("state").eq("dedupe_key", key).single();
      if (job?.state === "processed" || r.claimed === 0) break;
    }
    return phonic.calls.filter((c) => c.op === "delete" && c.id === conv).length;
  }

  it.each([
    ["in words", says(NO), "words"],
    ["through the tool", declineListed, "tool"],
  ])("refused %s: the event is finished and the call is deleted at the provider, once", async (label, edit, how) => {
    const conv = conversationId();
    if (label === "through the tool") expect((await tool(decline, forgetful, conv)).status).toBe("ok");
    await deletedMidway(conv);
    await ended(forgetful, conv, edit);

    const { data: event } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `conversation.ended:${conv}`).single();
    expect(event).toEqual({ state: "processed" });
    expect(await callOf(conv)).toBeNull();
    expect(await jobsOf(conv)).toMatchObject([{ dedupe_key: `recording.unkept:${conv}`, payload: { tenant_id: forgetful.tenant.tenantId, refused: how } }]);
    expect(await everywhere(forgetful, conv)).not.toContain("zebra-umbrella");
    expect(await deleteAtPhonic(conv)).toBe(1);
  });

  it("deleted with no refusal: nothing is asked of the provider", async () => {
    const conv = conversationId();
    await deletedMidway(conv);
    await ended(forgetful, conv);
    expect(await jobsOf(conv)).toEqual([]);
    expect(await callOf(conv)).toBeNull();
  });

  it("never delivered: reconciliation's reading of the no asks for the delete, only for the business that deleted it", async () => {
    const conv = conversationId();
    await deletedMidway(conv);
    const store = supabaseReconcileStore(db);
    const read = { refused: "words" as const, settled: true };
    expect(await store.hasFullCall(conv, alpha.tenant.providerAgentId, undefined, read)).toBe(true);
    expect(await jobsOf(conv)).toEqual([]);
    expect(await store.hasFullCall(conv, forgetful.tenant.providerAgentId, undefined, read)).toBe(true);
    expect(await deleteAtPhonic(conv)).toBe(1);
  });

  it("an event with a refusal that runs out of tries reaches staff", async () => {
    const conv = conversationId();
    broken.once = "apply_call_snapshot";
    await ended(forgetful, conv, says(NO), createServiceClient());
    const key = `conversation.ended:${conv}`;
    await db.from("webhook_inbox").update({ attempts: 7, next_attempt_at: new Date(0).toISOString() }).eq("dedupe_key", key);
    broken.once = "apply_call_snapshot";
    await drain(createServiceClient());
    const { data: row } = await db.from("webhook_inbox").select("state").eq("dedupe_key", key).single();
    expect(row).toEqual({ state: "dead" });
    const { data: alerts } = await db.from("billing_alerts").select("kind, dedupe_key").eq("tenant_id", forgetful.tenant.tenantId);
    expect(alerts).toContainEqual({ kind: "recording_refusal_not_saved", dedupe_key: `recording_refusal_not_saved:${forgetful.tenant.tenantId}:${conv}` });
  });
});
