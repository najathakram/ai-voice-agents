/**
 * B01 integration: signed Phonic webhook -> durable inbox -> processing -> calls/transcripts,
 * against the LOCAL Supabase stack. All payloads are synthetic fixtures (not live provider
 * evidence; see factory/EVIDENCE.md). SRS-09, SRS-16, SRS-17.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import {
  conversationId,
  endedPayload,
  signedHeaders,
  transferredPayload,
} from "../support/phonic-fixtures";
import {
  createMemberSession,
  createTenant,
  deleteTenant,
  serviceClient,
  type SyntheticTenant,
} from "../support/local-db";

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
let alpha: SyntheticTenant;
let bravo: SyntheticTenant;

async function deliver(payload: unknown, headersFor?: (body: string) => Headers) {
  const body = JSON.stringify(payload);
  return ingestPhonicWebhook(body, headersFor ? headersFor(body) : signedHeaders(body, secret));
}

async function drain() {
  // Run until nothing is claimable (bounded) so earlier-test leftovers cannot mask results.
  for (let i = 0; i < 10; i += 1) {
    const r = await processInboxBatch({ batch: 50 }, db);
    if (r.claimed === 0) return;
  }
}

async function callFor(conv: string) {
  const { data } = await db.from("calls").select("*").eq("provider_conversation_id", conv).maybeSingle();
  return data;
}

beforeAll(async () => {
  alpha = await createTenant(db, "alpha");
  bravo = await createTenant(db, "bravo");
});

afterAll(async () => {
  await deleteTenant(db, alpha.tenantId);
  await deleteTenant(db, bravo.tenantId);
});

describe("Phonic webhook ingest", () => {
  it("a tool call's recorded headers and any template variables never reach the inbox or any table (P51)", async () => {
    const conv = conversationId();
    const bearer = `${alpha.agentId}.not-a-real-secret-${conv}`;
    const payload = endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId });
    const items = payload.data.conversation.items as Record<string, unknown>[];
    items[1]!.tool_calls = [{ id: "tc_1", tool: { id: "tool_1", name: "knowledge_abcdef012345" }, endpoint_headers: { Authorization: `Bearer ${bearer}` }, request_body: { topic: "hours" }, response_status_code: 200 }];
    (payload.data.conversation as Record<string, unknown>).template_variables = { tool_secret: bearer };
    expect((await deliver(payload)).status).toBe(200);

    // Read while it still waits in the inbox: processing later replaces the stored body.
    const { data: inbox } = await db.from("webhook_inbox").select("payload").eq("dedupe_key", `conversation.ended:${conv}`).single();
    const stored = JSON.stringify(inbox?.payload);
    expect(stored).not.toContain("not-a-real-secret");
    expect(stored).toContain("knowledge_abcdef012345"); // the rest of the body is kept
    await drain();
    const call = await callFor(conv);
    const rows = await Promise.all([
      db.from("calls").select("*").eq("id", call!.id),
      db.from("transcript_turns").select("*").eq("call_id", call!.id),
      db.from("audit_log").select("*").eq("tenant_id", alpha.tenantId),
    ]);
    for (const r of rows) expect(JSON.stringify(r.data)).not.toContain("not-a-real-secret");
  });

  it("persists a verified event, processes it into a call with speaker transcript", async () => {
    const conv = conversationId();
    const res = await deliver(endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }));
    expect(res).toEqual({ status: 200, body: { received: true, duplicate: false } });

    const { data: inbox } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `conversation.ended:${conv}`).single();
    expect(inbox?.state).toBe("pending");

    await drain();
    const call = await callFor(conv);
    expect(call).toMatchObject({
      tenant_id: alpha.tenantId,
      agent_id: alpha.agentId,
      caller_e164: "+15550100001",
      dialed_e164: "+15550100002",
      duration_seconds: 125,
      status: "completed",
      recording_state: "pending",
      has_full_snapshot: true,
    });
    const { data: turns } = await db.from("transcript_turns").select("seq, speaker, text").eq("call_id", call!.id).order("seq");
    expect(turns).toEqual([
      { seq: 0, speaker: "assistant", text: "Thanks for calling. I'm the virtual receptionist; this call may be recorded." },
      { seq: 1, speaker: "caller", text: "Hi, my roof is leaking." },
    ]);

    const { data: processed } = await db.from("webhook_inbox").select("state, payload, tenant_id").eq("dedupe_key", `conversation.ended:${conv}`).single();
    expect(processed?.state).toBe("processed");
    expect(processed?.tenant_id).toBe(alpha.tenantId);
    expect(processed?.payload).toEqual({ event_type: "conversation.ended", scrubbed: true });
  });

  it("acknowledges a duplicate delivery without a second business effect", async () => {
    const conv = conversationId();
    const payload = endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId });
    expect((await deliver(payload)).body.duplicate).toBe(false);
    expect(await deliver(payload)).toEqual({ status: 200, body: { received: true, duplicate: true } });
    await drain();
    const { count } = await db.from("calls").select("id", { count: "exact", head: true }).eq("provider_conversation_id", conv);
    expect(count).toBe(1);
  });

  it.each([
    ["wrong secret", (body: string) => signedHeaders(body, "whsec_" + Buffer.from("not-the-secret-not-the-secret").toString("base64"))],
    ["stale timestamp", (body: string) => signedHeaders(body, secret, { at: new Date(Date.now() - 10 * 60_000) })],
    ["missing headers", () => new Headers({ "content-type": "application/json" })],
  ])("rejects %s with 401 and stores nothing", async (_label, headersFor) => {
    const conv = conversationId();
    const res = await deliver(endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }), headersFor);
    expect(res.status).toBe(401);
    const { count } = await db.from("webhook_inbox").select("id", { count: "exact", head: true }).like("dedupe_key", `%${conv}`);
    expect(count).toBe(0);
  });

  it("rejects a tampered body even with a valid signature for the original", async () => {
    const conv = conversationId();
    const original = JSON.stringify(endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }));
    const headers = signedHeaders(original, secret);
    const tampered = original.replace(alpha.providerAgentId, bravo.providerAgentId);
    const res = await ingestPhonicWebhook(tampered, headers);
    expect(res.status).toBe(401);
  });

  it("handles transfer-before-end ordering and withheld caller id", async () => {
    const conv = conversationId();
    await deliver(transferredPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }));
    await drain();
    expect(await callFor(conv)).toMatchObject({ status: "in_progress", disposition: "transferred", caller_withheld: true, caller_e164: null });

    await deliver(endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }));
    await drain();
    expect(await callFor(conv)).toMatchObject({ status: "completed", disposition: "transferred", transferred_to_e164: "+15550100009" });
  });

  it("dead-letters an event whose agent is not mapped to any tenant", async () => {
    const conv = conversationId();
    await deliver(endedPayload({ conversationId: conv, agentId: "agent_unmapped", projectId: "proj_unmapped" }));
    await drain();
    const { data } = await db.from("webhook_inbox").select("state, last_error").eq("dedupe_key", `conversation.ended:${conv}`).single();
    expect(data).toEqual({ state: "dead", last_error: "unmapped_agent" });
    expect(await callFor(conv)).toBeNull();
    const { data: dead } = await db.from("webhook_inbox").select("payload").eq("dedupe_key", `conversation.ended:${conv}`).single();
    expect(dead?.payload).toEqual({ event_type: "conversation.ended", dedupe_key: `conversation.ended:${conv}`, scrubbed: true });
  });

  it("dead-letters a project mismatch instead of trusting the agent id alone", async () => {
    const conv = conversationId();
    await deliver(endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: bravo.providerProjectId }));
    await drain();
    const { data } = await db.from("webhook_inbox").select("state, last_error").eq("dedupe_key", `conversation.ended:${conv}`).single();
    expect(data).toEqual({ state: "dead", last_error: "project_mismatch" });
  });

  it("requeues a dead-lettered event when it is delivered again after the mapping is fixed", async () => {
    const conv = conversationId();
    const payload = endedPayload({ conversationId: conv, agentId: "agent_fixed_later", projectId: alpha.providerProjectId });
    await deliver(payload);
    await drain();
    await db.from("agents").update({ provider_agent_id: "agent_fixed_later" }).eq("id", alpha.agentId);
    try {
      expect(await deliver(payload)).toEqual({ status: 200, body: { received: true, duplicate: false, requeued: true } });
      await drain();
      expect(await callFor(conv)).toMatchObject({ tenant_id: alpha.tenantId, status: "completed" });
    } finally {
      await db.from("agents").update({ provider_agent_id: alpha.providerAgentId }).eq("id", alpha.agentId);
    }
  });

  it("acknowledges a signed but unknown event type without storing it", async () => {
    const conv = conversationId();
    const res = await deliver({ event_type: "conversation.started", data: { conversation: { id: conv } } });
    expect(res).toEqual({ status: 200, body: { received: true, ignored: true } });
    const { count } = await db.from("webhook_inbox").select("id", { count: "exact", head: true }).like("dedupe_key", `%${conv}`);
    expect(count).toBe(0);
  });

  it("a signed webhook of type conversation.reconciled is ignored (it is our own event type, never a wire type)", async () => {
    const conv = conversationId();
    const payload = {
      ...endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }),
      event_type: "conversation.reconciled",
    };
    const res = await deliver(payload);
    expect(res).toEqual({ status: 200, body: { received: true, ignored: true } });
    const { count } = await db.from("webhook_inbox").select("id", { count: "exact", head: true }).like("dedupe_key", `%${conv}`);
    expect(count).toBe(0);
  });

  it("a mapped event that dies after the agent resolved carries its tenant on the dead row", async () => {
    const conv = conversationId();
    // The ended time is before the start time: the snapshot is refused (check violation 23514), a permanent failure.
    const payload = endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId });
    payload.data.conversation.ended_at = "2000-01-01T00:00:00.000Z";
    expect((await deliver(payload)).status).toBe(200);
    await drain();
    const { data: row } = await db.from("webhook_inbox").select("state, tenant_id").eq("dedupe_key", `conversation.ended:${conv}`).single();
    expect(row).toEqual({ state: "dead", tenant_id: alpha.tenantId });
  });

  it("rejects a signed payload whose conversation id is malformed", async () => {
    const res = await deliver({ event_type: "conversation.ended", data: { conversation: { id: "x".repeat(250) } } });
    expect(res.status).toBe(400);
  });

  it("concurrent workers apply each event exactly once", async () => {
    const convs = Array.from({ length: 6 }, () => conversationId());
    for (const conv of convs) {
      await deliver(endedPayload({ conversationId: conv, agentId: bravo.providerAgentId, projectId: bravo.providerProjectId, from: "+15550100077" }));
    }
    const results = await Promise.all([processInboxBatch({ batch: 3 }, db), processInboxBatch({ batch: 3 }, db), processInboxBatch({ batch: 3 }, db)]);
    await drain();
    const claimedTotal = results.reduce((n, r) => n + r.processed, 0);
    expect(claimedTotal).toBeLessThanOrEqual(6);
    const { count } = await db.from("calls").select("id", { count: "exact", head: true }).in("provider_conversation_id", convs);
    expect(count).toBe(6);
    const { count: turns } = await db.from("transcript_turns").select("call_id", { count: "exact", head: true }).eq("tenant_id", bravo.tenantId);
    expect(turns).toBe(12);
  });
});

describe("tenant isolation through real user sessions", () => {
  it("members read only their own tenant's calls, turns and recordings", async () => {
    const convA = conversationId();
    const convB = conversationId();
    await deliver(endedPayload({ conversationId: convA, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }));
    await deliver(endedPayload({ conversationId: convB, agentId: bravo.providerAgentId, projectId: bravo.providerProjectId }));
    await drain();
    const callA = await callFor(convA);
    const callB = await callFor(convB);

    const pathA = `${alpha.tenantId}/${callA!.id}/audio.wav`;
    const upload = await db.storage.from("recordings").upload(pathA, new Blob([new Uint8Array([82, 73, 70, 70])], { type: "audio/wav" }), { upsert: true });
    expect(upload.error).toBeNull();

    const ownerA = await createMemberSession(db, alpha.tenantId, "owner");
    const staffB = await createMemberSession(db, bravo.tenantId, "staff");

    const { data: aCalls } = await ownerA.client.from("calls").select("id, tenant_id");
    expect(aCalls?.every((c) => c.tenant_id === alpha.tenantId)).toBe(true);
    expect(aCalls?.some((c) => c.id === callA!.id)).toBe(true);

    const { data: crossCall } = await staffB.client.from("calls").select("id").eq("id", callA!.id);
    expect(crossCall).toEqual([]);
    const { data: crossTurns } = await staffB.client.from("transcript_turns").select("seq").eq("call_id", callA!.id);
    expect(crossTurns).toEqual([]);

    const ownSigned = await ownerA.client.storage.from("recordings").createSignedUrl(pathA, 60);
    expect(ownSigned.error).toBeNull();
    expect(ownSigned.data?.signedUrl).toContain("token=");
    const crossSigned = await staffB.client.storage.from("recordings").createSignedUrl(pathA, 60);
    expect(crossSigned.data).toBeNull();
    expect(crossSigned.error).not.toBeNull();

    const forged = await ownerA.client.from("calls").update({ summary: "tampered" }).eq("id", callB!.id).select();
    expect(forged.error).not.toBeNull();
    const writeOther = await ownerA.client.from("calls").update({ follow_up_status: "done" }).eq("id", callB!.id).select();
    expect(writeOther.error?.code).toBe("42501");
    const rpcOther = await ownerA.client.rpc("set_follow_up_status", { p_tenant_id: bravo.tenantId, p_call_id: callB!.id, p_status: "done" });
    expect(rpcOther.data).toBe(false);
    const rpcOwn = await ownerA.client.rpc("set_follow_up_status", { p_tenant_id: alpha.tenantId, p_call_id: callA!.id, p_status: "needs_action" });
    expect(rpcOwn.data).toBe(true);
    const { data: audit } = await db.from("audit_log").select("actor_user_id, action").eq("resource_id", callA!.id);
    expect(audit).toEqual([{ actor_user_id: ownerA.userId, action: "call.follow_up_status_set" }]);
    expect((await callFor(convB))?.follow_up_status).toBe("none");

    const inboxRead = await ownerA.client.from("webhook_inbox").select("id").limit(1);
    expect(inboxRead.error).not.toBeNull();

    await db.storage.from("recordings").remove([pathA]);
    await db.auth.admin.deleteUser(ownerA.userId);
    await db.auth.admin.deleteUser(staffB.userId);
  });

  it("revoking a membership removes access immediately", async () => {
    const member = await createMemberSession(db, alpha.tenantId, "manager");
    const before = await member.client.from("tenants").select("id");
    expect(before.data?.map((t) => t.id)).toEqual([alpha.tenantId]);
    await db.from("memberships").update({ active: false }).eq("user_id", member.userId);
    const after = await member.client.from("tenants").select("id");
    expect(after.data).toEqual([]);
    await db.auth.admin.deleteUser(member.userId);
  });
});
