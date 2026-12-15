/**
 * S7 B2 integration: full snapshot -> copy job -> private storage -> call reads available; sweep; deletions.
 * Local Supabase stack, synthetic audio generated here, a fake Phonic. CI runs it (needs the local stack).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { createCopyDeps, phonicAudioSource, runRecordingCopyBatch, type CopyDeps } from "@/modules/calls/recording-copy";
import { sweepStaleRecordings } from "@/modules/calls/recording-sweep";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { FakePhonic, fakeConversation } from "../support/fake-phonic";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
let tenant: SyntheticTenant;
const keys: string[] = [];

/** A tiny synthetic "wav": a RIFF tag plus filler. Never a recording of anyone. */
const wav = () => Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(2000, 3)]);

beforeAll(async () => {
  tenant = await createTenant(db, "recording");
});

afterAll(async () => {
  if (keys.length) await db.storage.from("recordings").remove(keys);
  await deleteTenant(db, tenant.tenantId);
});

async function seedCall(opts: { endedAgoMs?: number; recording?: "pending" | "none" } = {}) {
  const conv = conversationId();
  const ended = new Date(Date.now() - (opts.endedAgoMs ?? 20 * 60_000));
  const { data, error } = await db.rpc("apply_call_snapshot", {
    p_tenant_id: tenant.tenantId,
    p_agent_id: tenant.agentId,
    p_provider_conversation_id: conv,
    p_call: {
      started_at: new Date(ended.getTime() - 120_000).toISOString(),
      ended_at: ended.toISOString(),
      status: "completed",
      recording_state: opts.recording ?? "pending",
    },
    p_turns: [],
    p_full: true,
    p_event_at: ended.toISOString(),
  });
  if (error) throw error;
  const callId = data as string;
  keys.push(`${tenant.tenantId}/${callId}/audio.wav`);
  return { conv, callId };
}

async function enqueueCopy(conv: string, callId: string) {
  const { data, error } = await db.rpc("inbox_enqueue_if_absent", {
    p_provider: "phonic",
    p_dedupe_key: `recording.copy:${conv}`,
    p_delivery_id: null,
    p_event_type: "recording.copy",
    p_payload: { tenant_id: tenant.tenantId, call_id: callId, conversation_id: conv },
    p_lane: "job",
  });
  if (error) throw error;
  return data as string;
}

const stateOf = async (callId: string) => {
  const { data } = await db.from("calls").select("recording_state, audio_object_key").eq("id", callId).single();
  return data!;
};

const objectExists = async (callId: string) => {
  const { data } = await db.storage.from("recordings").list(`${tenant.tenantId}/${callId}`);
  return (data ?? []).some((o) => o.name === "audio.wav");
};

function depsFor(phonic: FakePhonic, over: Partial<CopyDeps> = {}): CopyDeps {
  return {
    ...createCopyDeps(db, phonicAudioSource(phonic)),
    fetchAudio: async () => new Response(new Uint8Array(wav()), { status: 200 }),
    ...over,
  };
}

/** Runs the copy route's batch until this call leaves pending (other tests' leftover jobs may be claimed first, one at a time: the bound only stops a loop that never ends). */
async function runUntilSettled(deps: CopyDeps, callId: string) {
  for (let i = 0; i < 500; i += 1) {
    const r = await runRecordingCopyBatch(db, deps, { leaseSeconds: 330 });
    if ((await stateOf(callId)).recording_state !== "pending" || r.claimed === 0) return;
  }
}

const fakeWith = (conv: string) =>
  new FakePhonic().add(fakeConversation({ id: conv, agentId: tenant.providerAgentId, projectId: tenant.providerProjectId, startedAt: new Date(Date.now() - 3600_000) }));

describe("recording copy", () => {
  it("a full snapshot with audio enqueues one copy job (ids only, no link)", async () => {
    const conv = conversationId();
    const body = JSON.stringify(endedPayload({ conversationId: conv, agentId: tenant.providerAgentId, projectId: tenant.providerProjectId }));
    await ingestPhonicWebhook(body, signedHeaders(body, secret));
    for (let i = 0; i < 10; i += 1) {
      const r = await processInboxBatch({ batch: 50 }, db);
      if (r.claimed === 0) break;
    }
    const { data: rows } = await db.from("webhook_inbox").select("lane, event_type, payload, dedupe_key").eq("dedupe_key", `recording.copy:${conv}`);
    expect(rows).toHaveLength(1);
    const { data: call } = await db.from("calls").select("id").eq("provider_conversation_id", conv).single();
    keys.push(`${tenant.tenantId}/${call!.id}/audio.wav`);
    expect(rows![0]).toMatchObject({ lane: "job", event_type: "recording.copy" });
    expect(rows![0]!.payload).toEqual({ tenant_id: tenant.tenantId, call_id: call!.id, conversation_id: conv });
    expect(JSON.stringify(rows![0]!.payload)).not.toMatch(/https?:/);
  });

  it("a copy lands, the call reads available with the fixed key", async () => {
    const { conv, callId } = await seedCall();
    expect(await enqueueCopy(conv, callId)).toBe("inserted");
    expect((await stateOf(callId)).recording_state).toBe("pending");
    await runUntilSettled(depsFor(fakeWith(conv)), callId);
    const after = await stateOf(callId);
    expect(after).toEqual({ recording_state: "available", audio_object_key: `${tenant.tenantId}/${callId}/audio.wav` });
    expect(await objectExists(callId)).toBe(true);
    const { data: audit } = await db.from("audit_log").select("action").eq("resource_id", callId).eq("action", "call.recording_stored");
    expect(audit).toHaveLength(1);
  });

  it("sweep during an in-flight copy keeps the copy", async () => {
    const { conv, callId } = await seedCall({ endedAgoMs: (26 * 60 + 1) * 60_000 });
    await enqueueCopy(conv, callId);
    // Claim this job directly: it is now processing with a live lease, as during a slow copy.
    let mine = false;
    for (let i = 0; i < 500 && !mine; i += 1) {
      const { data } = await db.rpc("inbox_claim", { p_batch: 1, p_lease_seconds: 300, p_lane: "job", p_event_type: "recording.copy" });
      mine = ((data ?? []) as Array<{ dedupe_key: string }>).some((r) => r.dedupe_key === `recording.copy:${conv}`);
      if (!data?.length) break;
    }
    expect(mine).toBe(true);
    await sweepStaleRecordings(db);
    expect((await stateOf(callId)).recording_state).toBe("pending");
    // The copy lands after the sweep ran.
    await db.storage.from("recordings").upload(`${tenant.tenantId}/${callId}/audio.wav`, wav(), { upsert: true, contentType: "audio/wav" });
    const { data: stored } = await db.rpc("call_recording_stored_service", {
      p_tenant_id: tenant.tenantId,
      p_call_id: callId,
      p_key: `${tenant.tenantId}/${callId}/audio.wav`,
    });
    expect(stored).toBe("stored");
    expect((await stateOf(callId)).recording_state).toBe("available");
    expect(await objectExists(callId)).toBe(true);
  });

  it("a pending call at 26 h 1 min with no live job reads failed", async () => {
    const { callId } = await seedCall({ endedAgoMs: (26 * 60 + 1) * 60_000 });
    await sweepStaleRecordings(db);
    expect((await stateOf(callId)).recording_state).toBe("failed");
    const { data: outcome } = await db.from("call_recording_outcomes").select("reason").eq("call_id", callId).single();
    expect(outcome).toEqual({ reason: "expired" });
  });

  it("a pending call at 25 h 59 min is left alone", async () => {
    const { callId } = await seedCall({ endedAgoMs: (25 * 60 + 59) * 60_000 });
    await sweepStaleRecordings(db);
    expect((await stateOf(callId)).recording_state).toBe("pending");
  });

  it("a sweep that finds the object marks the call available and never deletes it", async () => {
    const { callId } = await seedCall({ endedAgoMs: (27 * 60) * 60_000 });
    await db.storage.from("recordings").upload(`${tenant.tenantId}/${callId}/audio.wav`, wav(), { upsert: true, contentType: "audio/wav" });
    await sweepStaleRecordings(db);
    expect((await stateOf(callId)).recording_state).toBe("available");
    expect(await objectExists(callId)).toBe(true);
  });

  it("provider audio deleted ends as failed with no retries", async () => {
    const { conv, callId } = await seedCall();
    await enqueueCopy(conv, callId);
    await runUntilSettled(depsFor(new FakePhonic()), callId); // conversation unknown to the provider: 404
    expect((await stateOf(callId)).recording_state).toBe("failed");
    const { data: outcome } = await db.from("call_recording_outcomes").select("reason").eq("call_id", callId).single();
    expect(outcome).toEqual({ reason: "provider_deleted" });
    const { data: job } = await db.from("webhook_inbox").select("attempts, state").eq("dedupe_key", `recording.copy:${conv}`).single();
    expect(job).toEqual({ attempts: 1, state: "processed" });
  });

  it("call deleted mid-copy leaves no object", async () => {
    const { conv, callId } = await seedCall();
    await enqueueCopy(conv, callId);
    const deps = depsFor(fakeWith(conv), {
      fetchAudio: async () => {
        // The call disappears (tenant data removed) after the download started.
        await db.from("calls").delete().eq("id", callId);
        return new Response(new Uint8Array(wav()), { status: 200 });
      },
    });
    for (let i = 0; i < 30; i += 1) {
      const r = await runRecordingCopyBatch(db, deps, { leaseSeconds: 330 });
      const { data: job } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `recording.copy:${conv}`).single();
      if (job?.state !== "pending" || r.claimed === 0) break;
    }
    expect(await objectExists(callId)).toBe(false);
  });

  it("P58-f: a copy job whose business was deleted ends at once, processed on the first attempt", async () => {
    const gone = await createTenant(db, "recording-gone");
    const conv = conversationId();
    const ended = new Date(Date.now() - 20 * 60_000);
    const snap = await db.rpc("apply_call_snapshot", {
      p_tenant_id: gone.tenantId,
      p_agent_id: gone.agentId,
      p_provider_conversation_id: conv,
      p_call: { started_at: new Date(ended.getTime() - 120_000).toISOString(), ended_at: ended.toISOString(), status: "completed", recording_state: "pending" },
      p_turns: [],
      p_full: true,
      p_event_at: ended.toISOString(),
    });
    if (snap.error) throw snap.error;
    const queued = await db.rpc("inbox_enqueue_if_absent", {
      p_provider: "phonic", p_dedupe_key: `recording.copy:${conv}`, p_delivery_id: null, p_event_type: "recording.copy",
      p_payload: { tenant_id: gone.tenantId, call_id: snap.data as string, conversation_id: conv }, p_lane: "job",
    });
    expect(queued.data).toBe("inserted");
    // Not deleteTenant: that helper also removes the queued job, and the job is the thing under test.
    expect((await db.from("tenants").delete().eq("id", gone.tenantId)).error).toBeNull();
    for (let i = 0; i < 30; i += 1) {
      const r = await runRecordingCopyBatch(db, depsFor(new FakePhonic()), { leaseSeconds: 330 });
      const { data: job } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `recording.copy:${conv}`).single();
      if (job?.state === "processed" || r.claimed === 0) break;
    }
    const { data: job } = await db.from("webhook_inbox").select("attempts, state, last_error").eq("dedupe_key", `recording.copy:${conv}`).single();
    expect(job).toEqual({ attempts: 1, state: "processed", last_error: null });
  });

  it("refused consent: no copy is made", async () => {
    const { conv, callId } = await seedCall();
    await db.from("calls").update({ consent_state: "refused" }).eq("id", callId);
    await enqueueCopy(conv, callId);
    const phonic = fakeWith(conv);
    await runUntilSettled(depsFor(phonic), callId);
    expect(phonic.getCount(conv)).toBe(0);
    expect(await objectExists(callId)).toBe(false);
    expect((await stateOf(callId)).recording_state).toBe("pending");
  });

  it("a member session cannot read why a recording failed", async () => {
    const { createMemberSession } = await import("../support/local-db");
    const { callId } = await seedCall({ endedAgoMs: 27 * 3600_000 });
    await sweepStaleRecordings(db);
    const { client } = await createMemberSession(db, tenant.tenantId, "owner");
    const { error } = await client.from("call_recording_outcomes").select("reason").eq("call_id", callId);
    expect(error).not.toBeNull();
    const { data: call } = await client.from("calls").select("*").eq("id", callId).single();
    expect(Object.keys(call!).filter((k) => /error|reason|failure/.test(k))).toEqual([]);
  });
});

