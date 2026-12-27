/**
 * S7 B1 integration: Phonic reconciliation against the LOCAL Supabase stack with a fake Phonic API (no network).
 * Synthetic data only. Reconcile rows, recheck jobs, lanes, and the late-webhook merge. (ADR-005)
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { SLICE_MS, runReconcile, supabaseReconcileStore } from "@/modules/calls/reconcile";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { FakePhonic, fakeConversation } from "../support/fake-phonic";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
let alpha: SyntheticTenant;

beforeAll(async () => {
  alpha = await createTenant(db, "reconcile");
});

afterAll(async () => {
  await db.from("provider_sync_state").delete().eq("provider", "phonic").like("scope", `conversations:${alpha.providerProjectId}`);
  await deleteTenant(db, alpha.tenantId);
});

async function seedCursor(sliceStart: Date) {
  const { error } = await db.from("provider_sync_state").upsert(
    {
      provider: "phonic",
      scope: `conversations:${alpha.providerProjectId}`,
      slice_start: sliceStart.toISOString(),
      cursor_at: sliceStart.toISOString(),
      page_cursor: null,
    },
    { onConflict: "provider,scope" },
  );
  if (error) throw error;
}

async function cursor() {
  const { data } = await db
    .from("provider_sync_state")
    .select("slice_start, cursor_at, page_cursor")
    .eq("provider", "phonic")
    .eq("scope", `conversations:${alpha.providerProjectId}`)
    .single();
  return data!;
}

function reconcile(phonic: FakePhonic) {
  return runReconcile({ store: supabaseReconcileStore(db), phonic });
}

async function drain() {
  for (let i = 0; i < 10; i += 1) {
    const r = await processInboxBatch({ batch: 50 }, db);
    if (r.claimed === 0) return;
  }
}

async function inbox(key: string) {
  const { data } = await db.from("webhook_inbox").select("id, state, lane, attempts, event_type, payload").eq("dedupe_key", key);
  return data ?? [];
}

async function callFor(conv: string) {
  const { data } = await db.from("calls").select("*").eq("provider_conversation_id", conv).maybeSingle();
  return data;
}

/** A conversation that started `startedMinutesAgo` ago and ended `endedMinutesAgo` ago. */
function conversation(id: string, opts: { startedMinutesAgo: number; endedMinutesAgo: number | null; postCall?: boolean; from?: string | null }) {
  const now = new Date();
  return fakeConversation({
    id,
    agentId: alpha.providerAgentId,
    projectId: alpha.providerProjectId,
    startedAt: new Date(now.getTime() - opts.startedMinutesAgo * 60_000),
    endedAgoMs: opts.endedMinutesAgo === null ? null : opts.endedMinutesAgo * 60_000,
    now,
    postCall: opts.postCall,
    from: opts.from,
  });
}

describe("Phonic reconciliation (integration)", () => {
  it("only ACTIVE agents are polled: a draft agent with a made-up project is skipped, and the project name rides along (P51)", async () => {
    const draft = await createTenant(db, "reconcile-draft");
    try {
      await db.from("agents").update({ status: "draft" }).eq("id", draft.agentId);
      await db.from("agents").update({ provider_project_name: "main" }).eq("id", alpha.agentId);
      const mapped = await supabaseReconcileStore(db).mappedAgents();
      expect(mapped.map((a) => a.providerAgentId)).not.toContain(draft.providerAgentId);
      expect(mapped).toContainEqual({ projectId: alpha.providerProjectId, projectName: "main", providerAgentId: alpha.providerAgentId });
    } finally {
      await db.from("agents").update({ provider_project_name: null }).eq("id", alpha.agentId);
      await deleteTenant(db, draft.tenantId);
    }
  });


  it("a late real ended webhook after reconcile fills the caller number", async () => {
    const id = conversationId();
    const phonic = new FakePhonic().add(conversation(id, { startedMinutesAgo: 40, endedMinutesAgo: 20, from: null }));
    await seedCursor(new Date(Date.now() - 45 * 60_000));
    await reconcile(phonic);
    await drain();

    const first = await callFor(id);
    expect(first).toMatchObject({ tenant_id: alpha.tenantId, caller_e164: null, has_full_snapshot: true });

    const body = JSON.stringify(
      endedPayload({ conversationId: id, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: "+15550100001" }),
    );
    const res = await ingestPhonicWebhook(body, signedHeaders(body, secret));
    expect(res).toEqual({ status: 200, body: { received: true, duplicate: false } });
    await drain();

    const second = await callFor(id);
    expect(second?.caller_e164).toBe("+15550100001");
    const { count: calls } = await db.from("calls").select("id", { count: "exact", head: true }).eq("provider_conversation_id", id);
    expect(calls).toBe(1);
    const { count: turns } = await db.from("transcript_turns").select("seq", { count: "exact", head: true }).eq("call_id", second!.id);
    expect(turns).toBe(2); // one transcript set: the second snapshot replaced the first, it did not add to it
  });

  it("an in-progress conversation is not enqueued and parks a recheck", async () => {
    const id = conversationId();
    const phonic = new FakePhonic().add(conversation(id, { startedMinutesAgo: 40, endedMinutesAgo: null }));
    const sliceStart = new Date(Date.now() - 45 * 60_000);
    await seedCursor(sliceStart);
    await reconcile(phonic);

    expect(await inbox(`reconcile.ended:${id}`)).toHaveLength(0);
    const rechecks = await inbox(`reconcile.recheck:${id}`);
    expect(rechecks).toHaveLength(1);
    expect(rechecks[0]).toMatchObject({ lane: "job", state: "pending", event_type: "reconcile.recheck", payload: { conversation_id: id } });
    expect(new Date((await cursor()).cursor_at).getTime()).toBeGreaterThanOrEqual(sliceStart.getTime() + SLICE_MS);
  });

  it("200 backfill rows plus 1 live webhook: the live row is in the first batch", async () => {
    const tag = randomUUID().slice(0, 8);
    const rows = Array.from({ length: 200 }, (_, i) => ({
      provider: "phonic",
      dedupe_key: `reconcile.ended:conv_backfill-${tag}-${i}`,
      event_type: "conversation.reconciled",
      payload: { not: "a conversation" },
      lane: "reconcile",
    }));
    const { error } = await db.from("webhook_inbox").insert(rows);
    expect(error).toBeNull();

    const live = conversationId();
    const body = JSON.stringify(endedPayload({ conversationId: live, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }));
    expect((await ingestPhonicWebhook(body, signedHeaders(body, secret))).status).toBe(200);

    await processInboxBatch({ batch: 10 }, db);
    expect(await callFor(live)).toMatchObject({ tenant_id: alpha.tenantId });
    await drain();
    await drain();
  });

  it("a dead reconcile row stays dead across 3 runs", async () => {
    const id = conversationId();
    const key = `reconcile.ended:${id}`;
    const { error } = await db.from("webhook_inbox").insert({
      provider: "phonic",
      dedupe_key: key,
      event_type: "conversation.reconciled",
      payload: { event_type: "conversation.reconciled", dedupe_key: key, scrubbed: true },
      lane: "reconcile",
      state: "dead",
      attempts: 8,
    });
    expect(error).toBeNull();
    const phonic = new FakePhonic().add(conversation(id, { startedMinutesAgo: 40, endedMinutesAgo: 20 }));
    for (let run = 0; run < 3; run += 1) {
      await seedCursor(new Date(Date.now() - 45 * 60_000));
      await reconcile(phonic);
    }
    const rows = await inbox(key);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "dead", attempts: 8, payload: { scrubbed: true } });
  });

  it("a list item without post_call_transcript lands as partial; the one repair look keeps the live words and queues one copy", async () => {
    const id = conversationId();
    // 61 minutes ago: newer than every call earlier tests left behind, so the repair pass sees it first.
    const phonic = new FakePhonic().add(conversation(id, { startedMinutesAgo: 61, endedMinutesAgo: 40, postCall: false }));
    await seedCursor(new Date(Date.now() - 66 * 60_000));
    await reconcile(phonic);
    await drain();

    expect(await callFor(id)).toMatchObject({ tenant_id: alpha.tenantId, has_full_snapshot: false });
    expect(phonic.getCount(id)).toBe(0); // the call row did not exist yet when the first run's repair pass looked

    await reconcile(phonic);
    expect(phonic.getCount(id)).toBe(1);
    expect(await inbox(`reconcile.repair:${id}`)).toHaveLength(1);
    await reconcile(phonic);
    expect(phonic.getCount(id)).toBe(1); // once each: the repair row exists, so no second look
    expect(await inbox(`reconcile.repair:${id}`)).toHaveLength(1);

    await drain();
    const call = await callFor(id);
    expect(call).toMatchObject({ has_full_snapshot: true });
    const { data: turns } = await db.from("transcript_turns").select("text").eq("call_id", call!.id).order("seq");
    expect(turns?.map((t) => t.text)).toEqual(["Thanks for calling.", "hi i need a callback"]);
    expect(await inbox(`recording.copy:${id}`)).toHaveLength(1);
  });

  it("the repair look of a call whose caller refused the recording queues no copy and stores no words", async () => {
    const id = conversationId();
    const refused = conversation(id, { startedMinutesAgo: 61, endedMinutesAgo: 40, postCall: false });
    refused.items[1]!.live_transcript = "please don't record me";
    const phonic = new FakePhonic().add(refused);
    await seedCursor(new Date(Date.now() - 66 * 60_000));
    await reconcile(phonic);
    await drain();
    await reconcile(phonic);
    await drain();

    const call = await callFor(id);
    expect(call).toMatchObject({ has_full_snapshot: true, consent_state: "refused" });
    const { count } = await db.from("transcript_turns").select("seq", { count: "exact", head: true }).eq("call_id", call!.id);
    expect(count).toBe(0);
    expect(await inbox(`recording.copy:${id}`)).toHaveLength(0);
  });

  it("Q177: a no that only a later reading shows erases the words of the stored call and asks Phonic to delete it", async () => {
    const id = conversationId();
    const reading = conversation(id, { startedMinutesAgo: 40, endedMinutesAgo: 20 });
    const phonic = new FakePhonic().add(reading);
    await seedCursor(new Date(Date.now() - 45 * 60_000));
    await reconcile(phonic);
    await drain();
    const turns = async (callId: string) => (await db.from("transcript_turns").select("seq", { count: "exact", head: true }).eq("call_id", callId)).count;
    const stored = await callFor(id);
    expect(stored).toMatchObject({ has_full_snapshot: true, consent_state: "unknown" });
    expect(await turns(stored!.id)).toBe(2);

    reading.items[1]!.post_call_transcript = "Please don't record me.";
    await seedCursor(new Date(Date.now() - 45 * 60_000));
    await reconcile(phonic);
    expect(await callFor(id)).toMatchObject({ consent_state: "refused", summary: null, recording_state: "withheld" });
    expect(await turns(stored!.id)).toBe(0);
    expect(await inbox(`recording.forget:${id}`)).toHaveLength(1);
  });
});
