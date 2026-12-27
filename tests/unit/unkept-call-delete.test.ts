import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailProvider } from "@/integrations/email/provider";
import { runPlatformAlertEmails } from "@/modules/billing/platform-alerts";
import { HOLDING_GREETING } from "@/modules/receptionist/holding-lines";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { fakeConversation, FakePhonic } from "../support/fake-phonic";
import { buildReconciledPayload } from "@/integrations/phonic/reconciled";

// Q124: Phonic is asked to delete its copy of every call we count and do not store, and of no other. The real webhook
// ingest, reconcile store and recording job against in-memory rows. Synthetic only.

const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const OUT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CALL = "33333333-3333-4333-8333-333333333333";
/** What the published receptionist says first: not the holding line. */
const RECEPTIONIST = "Thanks for calling Acme. This call is recorded.";

type Row = Record<string, unknown>;

/** supabase-js over in-memory rows: the reads, the one upsert, the queue functions and the storage removal these paths use. */
function world() {
  const tables: Record<string, Row[]> = {
    tenants: [{ id: OUT, status: "active" }, { id: OTHER, status: "active" }],
    billing_subscriptions: [],
    agents: [
      { id: "agent-row-out", tenant_id: OUT, provider: "phonic", provider_agent_id: "agent_out", provider_project_id: "proj_1" },
      { id: "agent-row-other", tenant_id: OTHER, provider: "phonic", provider_agent_id: "agent_other", provider_project_id: "proj_1" },
    ],
    service_held_calls: [],
    calls: [],
    tool_calls: [],
    deleted_conversations: [],
    webhook_inbox: [],
    conversation_intents: [],
  };
  const gone = (tenant: unknown, conv: string) => tables.deleted_conversations!.some((r) => r.tenant_id === tenant && r.provider_conversation_id === conv);
  const enqueue = (row: Row) => {
    if (tables.webhook_inbox!.some((r) => r.provider === row.provider && r.dedupe_key === row.dedupe_key)) return "exists";
    tables.webhook_inbox!.push({ id: tables.webhook_inbox!.length + 1, state: "pending", attempts: 0, ...row });
    return "inserted";
  };
  /** The Q88 triggers on `calls` (migration 20261221100000): a saved no empties the call and queues its delete, once. */
  const keepRefusal = (call: Row | undefined) => {
    const conv = call?.provider_conversation_id;
    if (!db.follows || !call || !tables.conversation_intents!.some((i) => i.kind === "recording_refused" && i.tenant_id === call.tenant_id && i.provider_conversation_id === conv)) return;
    Object.assign(call, { consent_state: "refused", summary: null, turns: [], ...(call.recording_state === "deleted" ? {} : { recording_state: "withheld" }) });
    enqueue({ provider: "phonic", dedupe_key: `recording.forget:${conv}`, event_type: "recording.copy", lane: "job", max_attempts: 50, payload: { tenant_id: call.tenant_id, call_id: call.id, conversation_id: conv, forget: true } });
  };
  const db = {
    tables,
    broken: new Set<string>(),
    /** True: the copy queue and the Q88 triggers answer too, for tests that follow a stored call. */
    follows: false,
    clock: Date.now(),
    removed: [] as string[],
    alerts: [] as Row[],
    /** Database functions made to answer an error: name to SQLSTATE. */
    failing: {} as Record<string, string>,
    /** Told when the refusal is saved, so a test can see what was already done by then. */
    onRefuse: () => undefined as void,
    /** Runs before a call snapshot is written: the owner's delete can land there. */
    onApply: () => undefined as void,
    jobs: () => tables.webhook_inbox!.filter((r) => r.lane === "job"),
    lapse() {
      tables.billing_subscriptions!.push({ tenant_id: OUT, status: "canceled", pause_collection: false, cancel_at_period_end: false, past_due_since: null, created_at: new Date(0).toISOString() });
    },
    payAgain() {
      tables.billing_subscriptions!.length = 0;
    },
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const answer = (data: unknown) => (db.broken.has(table) ? { data: null, error: { message: "down" } } : { data, error: null });
      let patch: Row | null = null;
      const q = {
        select: () => q,
        update: (values: Row) => ((patch = values), q),
        is: (c: string, v: unknown) => ((rows = rows.filter((r) => (r[c] ?? null) === v)), q),
        eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), q),
        neq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] !== v)), q),
        in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), q),
        gte: (c: string, v: string) => ((rows = rows.filter((r) => Date.parse(r[c] as string) >= Date.parse(v))), q),
        lte: (c: string, v: string) => ((rows = rows.filter((r) => Date.parse(r[c] as string) <= Date.parse(v))), q),
        limit: (n: number) => ((rows = rows.slice(0, n)), q),
        maybeSingle: async () => answer(rows[0] ?? null),
        then: (ok: (v: unknown) => void) => {
          if (patch) for (const r of rows) Object.assign(r, patch);
          ok(answer(rows));
        },
        async upsert(row: Row, options: { onConflict: string; ignoreDuplicates: boolean }) {
          if (db.broken.has(`${table}:write`)) return { error: { message: "down" } };
          expect(options).toEqual({ onConflict: "provider,dedupe_key", ignoreDuplicates: true });
          enqueue(row);
          return { error: null };
        },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      const conv = args.p_conversation_id as string;
      if (db.failing[name]) return { data: null, error: { code: db.failing[name] } };
      if (name === "recording_refuse_service") {
        db.onRefuse();
        // The trigger on conversation_intents (migration 20261215070000): this business's deleted conversation takes no row.
        if (gone(args.p_tenant_id, conv)) return { data: null, error: { code: "P0005" } };
        tables.conversation_intents!.push({ tenant_id: args.p_tenant_id, provider_conversation_id: conv, kind: "recording_refused" });
        keepRefusal(tables.calls!.find((r) => r.provider_conversation_id === conv && r.tenant_id === args.p_tenant_id));
        return { data: null, error: null };
      }
      if (name === "apply_call_snapshot") {
        db.onApply();
        const c = args.p_provider_conversation_id as string;
        if (gone(args.p_tenant_id, c)) return { data: null, error: null };
        const sent = args.p_call as Row;
        let call = tables.calls!.find((r) => r.provider_conversation_id === c);
        if (!call) tables.calls!.push((call = { id: CALL, tenant_id: args.p_tenant_id, agent_id: args.p_agent_id, provider: "phonic", provider_conversation_id: c, consent_state: "unknown", recording_state: "none", turns: [] }));
        // As the database merges: what is sent wins over nothing, never the other way; turns are replaced by a full snapshot only.
        for (const k of ["caller_e164", "started_at", "ended_at", "duration_seconds", "summary"]) call[k] = sent[k] ?? call[k] ?? null;
        if (call.recording_state === "none") call.recording_state = sent.recording_state;
        if (args.p_full) Object.assign(call, { has_full_snapshot: true, turns: args.p_turns });
        keepRefusal(call);
        return { data: CALL, error: null };
      }
      if (name === "service_held_call_record_service") {
        const stored =
          tables.calls!.some((r) => r.provider_conversation_id === conv) ||
          tables.tool_calls!.some((r) => r.provider_conversation_id === conv) ||
          tables.webhook_inbox!.some((r) => r.dedupe_key === `conversation.ended:${conv}`);
        if (stored) return { data: false, error: null };
        if (!tables.service_held_calls!.some((r) => r.provider_conversation_id === conv)) {
          tables.service_held_calls!.push({ tenant_id: args.p_tenant_id, provider_conversation_id: conv });
        }
        return { data: true, error: null };
      }
      if (name === "inbox_enqueue") {
        tables.webhook_inbox!.push({ id: tables.webhook_inbox!.length + 1, provider: "phonic", dedupe_key: args.p_dedupe_key, event_type: args.p_event_type, payload: args.p_payload, lane: "event", state: "pending", attempts: 0, max_attempts: 8 });
        return { data: "inserted", error: null };
      }
      if (name === "inbox_enqueue_if_absent" && db.follows) {
        return { data: enqueue({ provider: args.p_provider, dedupe_key: args.p_dedupe_key, event_type: args.p_event_type, payload: args.p_payload, lane: args.p_lane, max_attempts: 8 }), error: null };
      }
      if (name === "urgent_intent_check_service") {
        tables.conversation_intents!.push({ tenant_id: args.p_tenant_id, provider_conversation_id: conv, kind: "urgent", reason: args.p_reason });
        return { data: null, error: null };
      }
      if (name === "inbox_claim") {
        const lane = (args.p_lane as string | undefined) ?? "job";
        const due = tables.webhook_inbox!.filter((r) => r.lane === lane && (r.state === "pending" || r.state === "failed") && !(Date.parse(r.next_attempt_at as string) > db.clock));
        const claimed = due.slice(0, args.p_batch as number);
        for (const r of claimed) Object.assign(r, { state: "processing", attempts: (r.attempts as number) + 1, claim_token: "token" });
        return { data: claimed.map((r) => ({ ...r })), error: null };
      }
      if (name === "inbox_complete" || name === "inbox_fail") {
        const row = tables.webhook_inbox!.find((r) => r.id === args.p_id)!;
        if (name === "inbox_complete") Object.assign(row, { state: "processed" });
        else {
          const state = args.p_permanent || (row.attempts as number) >= (row.max_attempts as number) ? "dead" : "failed";
          Object.assign(row, { state, next_attempt_at: new Date(db.clock + 3_600_000).toISOString(), last_error: args.p_error });
          return { data: state, error: null };
        }
        return { data: null, error: null };
      }
      if (name === "billing_alert_record") {
        if (!db.alerts.some((a) => a.p_dedupe_key === args.p_dedupe_key)) db.alerts.push(args);
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
    storage: { from: () => ({ remove: async (keys: string[]) => (db.removed.push(...keys), { error: null }) }) },
  };
  return db;
}

let db = world();
let phonic = new FakePhonic();
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => db }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({ PHONIC_WEBHOOK_SECRET: SECRET }) }));
vi.mock("@/modules/billing/plan", () => ({ getActivePlan: async () => ({ graceDays: 7 }) }));

const { ingestPhonicWebhook } = await import("@/modules/calls/ingest");
const { runReconcile, supabaseReconcileStore } = await import("@/modules/calls/reconcile");
const { processInboxBatch } = await import("@/modules/calls/process");
const { createCopyDeps, phonicAudioSource, runRecordingCopyBatch } = await import("@/modules/calls/recording-copy");

const asClient = () => db as unknown as SupabaseClient;

/** A conversation Phonic holds, and the webhook that reports it ended. */
async function deliver(conv: string, agentId = "agent_out", words = "Hi, my roof is leaking.", greeting: string | null = HOLDING_GREETING) {
  // Null: the payload carries no `welcome_message` at all.
  const payload = endedPayload({ conversationId: conv, agentId, projectId: "proj_1", greeting: greeting ?? undefined });
  payload.data.conversation.items[1]!.post_call_transcript = words;
  const body = JSON.stringify(payload);
  return ingestPhonicWebhook(body, signedHeaders(body, SECRET));
}
const atPhonic = (conv: string) => phonic.add(fakeConversation({ id: conv, agentId: "agent_out", projectId: "proj_1", startedAt: new Date(Date.now() - 3600_000) }));
/** The same ended event of a call the receptionist (not the holding line) answered. */
const answered = (conv: string, words = "Hi, my roof is leaking.") => deliver(conv, "agent_out", words, RECEPTIONIST);
/** An analysis or transferred event: no agent, no greeting. */
async function deliverOther(conv: string, eventType: "conversation.analysis" | "conversation.transferred") {
  const body = JSON.stringify({ event_type: eventType, created_at: new Date().toISOString(), data: { conversation: { id: conv }, call_info: { to_phone_number: "+15550100002" } } });
  return ingestPhonicWebhook(body, signedHeaders(body, SECRET));
}
const reconciled = (conv: string, greeting: string | undefined = HOLDING_GREETING) => supabaseReconcileStore(asClient()).hasFullCall(conv, "agent_out", greeting);
const events = () => db.tables.webhook_inbox!.filter((r) => r.lane === "event");
const deletes = () => phonic.calls.filter((c) => c.op === "delete").map((c) => c.id);

/** Runs the recording job `after` milliseconds from now. */
async function runJobs(after = 3_600_000) {
  db.clock += after;
  return runRecordingCopyBatch(asClient(), createCopyDeps(asClient(), phonicAudioSource(phonic)), { leaseSeconds: 330, batch: 10 });
}

/** One real reconcile pass over the listing: the real "do we hold it" checks, the cursor and queue kept in memory. */
async function pass(saved: Array<{ cursorAt: Date | null; result: string }> = []) {
  const real = supabaseReconcileStore(asClient());
  const parked: string[] = [];
  await runReconcile({
    phonic,
    store: {
      ...real,
      acquireLease: async () => "lease",
      releaseLease: async () => undefined,
      mappedAgents: async () => [{ projectId: "proj_1", providerAgentId: "agent_out" }],
      getState: async () => ({ sliceStart: new Date(Date.now() - 3660_000), cursorAt: null, pageCursor: null, lastRunAt: null }),
      saveState: async (_projectId, state, result) => void saved.push({ cursorAt: state.cursorAt, result }),
      claimRechecks: async () => [],
      repairCandidates: async () => [],
      enqueueIfAbsent: async (row) => (parked.push(row.dedupeKey), "inserted"),
    },
  });
  return parked;
}

beforeEach(() => {
  db = world();
  phonic = new FakePhonic();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("a call we count and do not store is deleted at Phonic", () => {
  it.each([
    ["a holding-line call", "Hi, my roof is leaking.", false],
    ["a refusal in words, service stopped before the webhook", "Please don't record me.", false],
    ["a refusal through the tool while already out of service (nothing was written)", "Hi.", false],
    ["a refusal through the tool whose first record was not written, then service stopped", "Hi.", true],
  ])("%s", async (_name, words, intent) => {
    const conv = conversationId();
    atPhonic(conv);
    if (intent) db.tables.conversation_intents!.push({ tenant_id: OUT, provider_conversation_id: conv, kind: "recording_refused" });
    db.lapse();
    expect((await deliver(conv, "agent_out", words)).status).toBe(200);
    expect(await runJobs()).toMatchObject({ claimed: 1, discarded: 1 });
    expect(deletes()).toEqual([conv]);
    // Only ids are queued: no number, no words.
    const queued = JSON.stringify(db.tables.webhook_inbox);
    expect(queued).not.toContain("+15550100001");
    expect(queued).not.toContain(words);
  });

  it("a call the webhook never delivered, counted by reconciliation", async () => {
    const conv = conversationId();
    atPhonic(conv);
    db.lapse();
    expect(await reconciled(conv)).toBe(true);
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it("waits out the settle window, and gets 50 attempts", async () => {
    const conv = conversationId();
    atPhonic(conv);
    db.lapse();
    await deliver(conv);
    expect(db.jobs()).toMatchObject([{ max_attempts: 50, event_type: "recording.copy" }]);
    expect(await runJobs(14 * 60_000)).toMatchObject({ claimed: 0 });
    expect(await runJobs(2 * 60_000)).toMatchObject({ claimed: 1 });
  });

  it("replays, of the webhook and of reconciliation, ask once", async () => {
    const conv = conversationId();
    atPhonic(conv);
    db.lapse();
    await deliver(conv);
    await deliver(conv);
    await reconciled(conv);
    await runJobs();
    await deliver(conv);
    await runJobs();
    expect(db.jobs()).toHaveLength(1);
    expect(deletes()).toEqual([conv]);
  });

  it("a queue write that fails makes the webhook be delivered again, and the retry queues it", async () => {
    const conv = conversationId();
    atPhonic(conv);
    db.lapse();
    db.broken.add("webhook_inbox:write");
    expect((await deliver(conv)).status).toBe(500);
    db.broken.clear();
    db.payAgain();
    expect((await deliver(conv)).status).toBe(200);
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it("the business pays again before the job runs: the call was never stored, so it is still deleted", async () => {
    const conv = conversationId();
    atPhonic(conv);
    db.lapse();
    await deliver(conv);
    db.payAgain();
    await deliver(conv);
    await runJobs();
    expect(db.tables.webhook_inbox!.filter((r) => r.lane === "event")).toEqual([]);
    expect(deletes()).toEqual([conv]);
  });

  it("Phonic still busy with the call is retried; already gone is done", async () => {
    const conv = conversationId();
    atPhonic(conv);
    db.lapse();
    await deliver(conv);
    phonic.failNext("conflict");
    expect(await runJobs()).toMatchObject({ retried: 1 });
    expect(await runJobs(2 * 3_600_000)).toMatchObject({ discarded: 1 });

    const gone = conversationId();
    await deliver(gone);
    expect(await runJobs()).toMatchObject({ discarded: 1, retried: 0 });
  });
});

describe("a call we store, or may store, is never deleted", () => {
  /** The call was counted, then this turned out to be true of it before the job ran. */
  async function counted(then: (conv: string) => void) {
    const conv = conversationId();
    atPhonic(conv);
    db.lapse();
    await deliver(conv);
    then(conv);
    return conv;
  }
  const callRow = (conv: string, over: Row = {}) =>
    db.tables.calls!.push({ id: CALL, tenant_id: OUT, provider: "phonic", provider_conversation_id: conv, consent_state: "unknown", recording_state: "available", ...over });

  it.each(["available", "pending", "failed", "none"])("a stored call with recording %s", async (recording_state) => {
    await counted((conv) => callRow(conv, { recording_state }));
    expect(await runJobs()).toMatchObject({ skipped: 1 });
    expect(deletes()).toEqual([]);
    expect(db.removed).toEqual([]);
  });

  it("a conversation another business stores, even as refused", async () => {
    await counted((conv) => callRow(conv, { tenant_id: OTHER, consent_state: "refused" }));
    await runJobs();
    expect(deletes()).toEqual([]);
    expect(db.removed).toEqual([]);
  });

  it("a job naming a business that did not count the call", async () => {
    await counted(() => Object.assign(db.tables.service_held_calls![0]!, { tenant_id: OTHER }));
    expect(await runJobs()).toMatchObject({ retried: 1 });
    expect(deletes()).toEqual([]);
  });

  it.each(["pending", "processing", "failed", "dead", "processed"])("an ended event of the call is in the queue (%s): storing is not settled", async (state) => {
    await counted((conv) => db.tables.webhook_inbox!.push({ id: 90, provider: "phonic", dedupe_key: `conversation.ended:${conv}`, lane: "event", state }));
    expect(await runJobs()).toMatchObject({ retried: 1 });
    expect(deletes()).toEqual([]);
  });

  it("a reconciled row of the call is in the queue", async () => {
    await counted((conv) => db.tables.webhook_inbox!.push({ id: 90, provider: "phonic", dedupe_key: `reconcile.ended:${conv}`, lane: "reconcile", state: "pending" }));
    await runJobs();
    expect(deletes()).toEqual([]);
  });

  it("a tool ran in the call", async () => {
    await counted((conv) => db.tables.tool_calls!.push({ id: "t", tenant_id: OUT, provider_conversation_id: conv }));
    await runJobs();
    expect(deletes()).toEqual([]);
  });

  it.each(["service_held_calls", "calls", "webhook_inbox", "tool_calls"])("%s cannot be read", async (table) => {
    await counted(() => db.broken.add(table));
    expect(await runJobs()).toMatchObject({ retried: 1 });
    expect(deletes()).toEqual([]);
  });

  it("after ten attempts that cannot tell, staff are alerted once, and the job stays", async () => {
    const conv = await counted((c) => db.tables.tool_calls!.push({ id: "t", tenant_id: OUT, provider_conversation_id: c }));
    for (let i = 0; i < 11; i += 1) await runJobs(2 * 3_600_000);
    expect(db.alerts).toMatchObject([{ p_kind: "recording_refusal_not_saved", p_tenant_id: OUT, p_dedupe_key: `recording_refusal_not_saved:${OUT}:${conv}:delete` }]);
    expect(db.jobs()).toMatchObject([{ state: "failed" }]);
    expect(deletes()).toEqual([]);
  });

  it("a call row is never deleted from here, even refused: the refusal queues its own delete (Q88 trigger)", async () => {
    await counted((c) => callRow(c, { consent_state: "refused", recording_state: "withheld" }));
    expect(await runJobs()).toMatchObject({ skipped: 1 });
    expect(deletes()).toEqual([]);
    expect(db.removed).toEqual([]);
  });

  it("an in-service business's call queues no delete", async () => {
    const conv = conversationId();
    db.lapse();
    await deliver(conv, "agent_other");
    expect(db.jobs()).toEqual([]);
  });
});

describe("a call the receptionist answered is stored, however late its event arrives", () => {
  const paths = [
    ["webhook", async (conv: string, greeting: string | null) => void (await deliver(conv, "agent_out", "Hi.", greeting))],
    ["reconciliation", async (conv: string, greeting: string | null) => expect(await supabaseReconcileStore(asClient()).hasFullCall(conv, "agent_out", greeting)).toBe(false)],
  ] as const;

  describe.each(paths)("%s", (path, arrive) => {
    it.each([
      ["the receptionist's greeting", RECEPTIONIST],
      ["no greeting at all", null],
    ])("after the lapse, with %s: not counted, nothing asked of Phonic", async (_name, greeting) => {
      const conv = conversationId();
      atPhonic(conv);
      db.lapse();
      await arrive(conv, greeting);
      expect(db.tables.service_held_calls).toEqual([]);
      expect(db.jobs()).toEqual([]);
      expect(events()).toHaveLength(path === "webhook" ? 1 : 0);
    });
  });

  it("with a refusal: stored like any call, so the refusal path keeps the no and deletes it (integration test)", async () => {
    const conv = conversationId();
    db.lapse();
    await answered(conv, "Please don't record me.");
    expect(events()).toMatchObject([{ dedupe_key: `conversation.ended:${conv}` }]);
    expect(db.tables.service_held_calls).toEqual([]);
    expect(db.jobs()).toEqual([]);
  });

  it("counted before the greeting was looked at, then delivered again: still not stored, and not deleted", async () => {
    const conv = conversationId();
    db.lapse();
    db.tables.service_held_calls!.push({ tenant_id: OUT, provider_conversation_id: conv });
    await answered(conv);
    await reconciled(conv, RECEPTIONIST);
    await deliverOther(conv, "conversation.analysis");
    expect(events()).toEqual([]);
    expect(db.jobs()).toEqual([]);
  });

  it.each(["conversation.analysis", "conversation.transferred"] as const)("%s first, then a holding-line call: counted once, the early event is finished", async (eventType) => {
    const conv = conversationId();
    atPhonic(conv);
    db.lapse();
    await deliverOther(conv, eventType);
    expect(db.tables.service_held_calls).toEqual([]);
    expect(events()).toHaveLength(1);
    await deliver(conv);
    expect(db.tables.service_held_calls).toHaveLength(1);
    expect(await processInboxBatch({}, asClient())).toMatchObject({ claimed: 1, processed: 1, retried: 0, dead: 0 });
    // Finished without a write: no call row for a counted call (apply_call_snapshot is never reached).
    expect(db.tables.calls).toEqual([]);
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it("an analysis event first, then the receptionist's call: both are queued to be stored", async () => {
    const conv = conversationId();
    db.lapse();
    await deliverOther(conv, "conversation.analysis");
    await answered(conv);
    expect(events().map((r) => r.dedupe_key)).toEqual([`conversation.analysis:${conv}`, `conversation.ended:${conv}`]);
    expect(db.tables.service_held_calls).toEqual([]);
  });

  it("an early event whose call is unknown still waits", async () => {
    db.lapse();
    await deliverOther(conversationId(), "conversation.analysis");
    expect(await processInboxBatch({}, asClient())).toMatchObject({ claimed: 1, processed: 0, retried: 1 });
  });
});

describe("the staff email for a recording alert", () => {
  const emailed = async (dedupeKey: string) => {
    const texts: string[] = [];
    await runPlatformAlertEmails({
      store: { listUndelivered: async () => [{ id: "a", kind: "recording_refusal_not_saved", tenantId: OUT, dedupeKey, createdAt: "2026-12-22T00:00:00Z" }], markDelivered: async () => undefined },
      email: { configured: () => true, send: async (m) => (texts.push(`${m.subject}\n${m.text}`), { kind: "sent", providerMessageId: "e" }) } as EmailProvider,
      to: "staff@example.test",
    });
    return texts[0]!;
  };

  it("a delete that has not gone through is not called an unsaved refusal", async () => {
    const stuck = await emailed(`recording_refusal_not_saved:${OUT}:conv-1:delete`);
    expect(stuck.split("\n").slice(0, 2)).toEqual(["oiee billing alert: a recording delete has not gone through", "Billing alert: a recording delete has not gone through"]);
    expect(await emailed(`recording_refusal_not_saved:${OUT}:conv-1`)).toContain("oiee billing alert: recording_refusal_not_saved");
    expect(await emailed(`recording_refusal_not_saved:${OUT}:conv-1`)).toContain("a caller refused the recording and it may not have been saved");
  });
});

describe("Q135: a refused call whose customer is deleted before its event is processed", () => {
  /** What contact_delete_records leaves: the marker, and no record of a refusal the tool saved. */
  const deletedBy = (conv: string, tenant = OUT) => db.tables.deleted_conversations!.push({ tenant_id: tenant, provider: "phonic", provider_conversation_id: conv });
  type How = "words" | "tool" | "none";
  const NO = "Please don't record me.";
  const listDecline = (items: Array<{ tool_calls?: unknown }>) => void (items[0]!.tool_calls = [{ tool: { id: "t1", name: "decline_recording_0a1b2c3d4e5f" }, response_status_code: 200 }]);

  /** The ended webhook of a call the receptionist answered, with the caller's no in words, as a listed tool call, or not at all. */
  async function arrive(conv: string, how: How) {
    const payload = endedPayload({ conversationId: conv, agentId: "agent_out", projectId: "proj_1", greeting: RECEPTIONIST });
    if (how === "words") payload.data.conversation.items[1]!.post_call_transcript = NO;
    if (how === "tool") listDecline(payload.data.conversation.items);
    const body = JSON.stringify(payload);
    expect((await ingestPhonicWebhook(body, signedHeaders(body, SECRET))).status).toBe(200);
  }
  const drain = () => processInboxBatch({}, asClient());
  /** The next delivery of every row that is waiting to be retried. */
  const retry = () => ((db.clock += 3_700_000), events().forEach((r) => delete r.next_attempt_at), drain());
  const alertKeys = () => db.alerts.map((a) => a.p_dedupe_key);

  it.each(["words", "tool"] as const)("refused (%s): the event is finished and Phonic is asked to delete its copy", async (how) => {
    const conv = conversationId();
    atPhonic(conv);
    deletedBy(conv);
    await arrive(conv, how);
    expect(await drain()).toMatchObject({ processed: 1, retried: 0, dead: 0 });
    expect(events()).toMatchObject([{ state: "processed" }]);
    expect(db.jobs()).toMatchObject([{ dedupe_key: `recording.unkept:${conv}`, max_attempts: 50, payload: { tenant_id: OUT, conversation_id: conv, forget: true, refused: how } }]);
    const queued = JSON.stringify(db.jobs());
    expect(queued).not.toContain("+15550100001");
    expect(queued).not.toContain(NO);
    expect(await runJobs()).toMatchObject({ claimed: 1, discarded: 1 });
    expect(deletes()).toEqual([conv]);
    expect(db.tables.calls).toEqual([]);
    expect(db.alerts).toEqual([]);
  });

  it("deleted between the save of the no and the write of the call: Phonic is still asked", async () => {
    const conv = conversationId();
    atPhonic(conv);
    db.onApply = () => void deletedBy(conv);
    await arrive(conv, "tool");
    expect(await drain()).toMatchObject({ processed: 1 });
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it("the event again asks once", async () => {
    const conv = conversationId();
    atPhonic(conv);
    deletedBy(conv);
    await arrive(conv, "words");
    await drain();
    await runJobs();
    events()[0]!.state = "pending";
    expect(await retry()).toMatchObject({ processed: 1 });
    await runJobs();
    expect(db.jobs().filter((r) => r.lane === "job")).toHaveLength(1);
    expect(deletes()).toEqual([conv]);
  });

  it("deleted with no refusal: Phonic is not asked (the delete window says that copy stays)", async () => {
    const conv = conversationId();
    atPhonic(conv);
    deletedBy(conv);
    await arrive(conv, "none");
    expect(await drain()).toMatchObject({ processed: 1 });
    expect(db.jobs()).toEqual([]);
    expect(deletes()).toEqual([]);
  });

  it("another business's deleted conversation is not deleted at Phonic", async () => {
    const conv = conversationId();
    atPhonic(conv);
    deletedBy(conv, OTHER);
    await arrive(conv, "words");
    await drain();
    expect(db.jobs()).toEqual([]);
    expect(deletes()).toEqual([]);
  });

  it.each([
    ["no marker at all", undefined],
    ["only another business's marker", OTHER],
  ])("a job that carries a refusal does not delete with %s", async (_name, marker) => {
    const conv = conversationId();
    atPhonic(conv);
    if (marker) deletedBy(conv, marker);
    db.tables.webhook_inbox!.push({ id: 1, provider: "phonic", dedupe_key: `recording.unkept:${conv}`, event_type: "recording.copy", lane: "job", state: "pending", attempts: 0, max_attempts: 50, payload: { tenant_id: OUT, conversation_id: conv, forget: true, refused: "words" } });
    expect(await runJobs()).toMatchObject({ retried: 1 });
    expect(deletes()).toEqual([]);
  });

  it("a blank row left for billing is a row: never deleted from here, and staff are told", async () => {
    const conv = conversationId();
    atPhonic(conv);
    deletedBy(conv);
    db.tables.calls!.push({ id: CALL, tenant_id: OUT, provider: "phonic", provider_conversation_id: conv, consent_state: "unknown", recording_state: "deleted" });
    await arrive(conv, "words");
    await drain();
    expect(db.jobs()).toHaveLength(1);
    for (let i = 0; i < 11; i += 1) await runJobs(2 * 3_600_000);
    expect(deletes()).toEqual([]);
    expect(alertKeys()).toEqual([`recording_refusal_not_saved:${OUT}:${conv}:delete`]);
  });

  it("any other error from the save of the no retries the event, with nothing queued or stored", async () => {
    const conv = conversationId();
    atPhonic(conv);
    db.failing.recording_refuse_service = "XX000";
    await arrive(conv, "words");
    expect(await drain()).toMatchObject({ processed: 0, retried: 1 });
    expect(events()).toMatchObject([{ state: "failed", last_error: "recording_refuse_failed" }]);
    expect(db.jobs()).toEqual([]);
    expect(db.tables.calls).toEqual([]);
  });

  it("a blank row that says refused is kept: the job finishes, nothing is deleted and no one is paged", async () => {
    const conv = conversationId();
    atPhonic(conv);
    deletedBy(conv);
    db.tables.calls!.push({ id: CALL, tenant_id: OUT, provider: "phonic", provider_conversation_id: conv, consent_state: "refused", recording_state: "deleted" });
    await arrive(conv, "words");
    await drain();
    expect(await runJobs()).toMatchObject({ skipped: 1, retried: 0 });
    expect(deletes()).toEqual([]);
  });

  it("a queue write that fails retries the event, and the retry queues the delete", async () => {
    const conv = conversationId();
    atPhonic(conv);
    deletedBy(conv);
    await arrive(conv, "words");
    db.broken.add("webhook_inbox:write");
    expect(await drain()).toMatchObject({ retried: 1 });
    db.broken.clear();
    expect(await retry()).toMatchObject({ processed: 1 });
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it("reconciled from a row queued before the delete: Phonic is asked", async () => {
    const conv = conversationId();
    const conversation = atPhonicWith(conv, "words");
    db.tables.webhook_inbox!.push({ id: 1, provider: "phonic", dedupe_key: `reconcile.ended:${conv}`, event_type: "conversation.reconciled", lane: "reconcile", state: "pending", attempts: 0, max_attempts: 8, payload: buildReconciledPayload(conversation) });
    deletedBy(conv);
    expect(await drain()).toMatchObject({ processed: 1 });
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  /** A conversation as Phonic lists it, with the caller's no in words, as a listed tool call, or not at all. */
  function atPhonicWith(conv: string, how: How, endedAgoMs: number | null = 20 * 60_000) {
    const conversation = fakeConversation({ id: conv, agentId: "agent_out", projectId: "proj_1", startedAt: new Date(Date.now() - 3600_000), endedAgoMs, greeting: RECEPTIONIST });
    if (how === "words") conversation.items[1]!.post_call_transcript = NO;
    if (how === "tool") listDecline(conversation.items as unknown as Array<{ tool_calls?: unknown }>);
    phonic.add(conversation);
    return conversation;
  }

  it.each(["words", "tool"] as const)("never delivered, then deleted, the refusal (%s) read by reconciliation: Phonic is asked, nothing is queued for storing", async (how) => {
    const conv = conversationId();
    atPhonicWith(conv, how);
    deletedBy(conv);
    expect(await pass()).toEqual([]);
    await pass();
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it.each([
    ["deleted with no refusal", "none" as const, OUT],
    ["another business's deleted conversation", "words" as const, OTHER],
  ])("reconciliation, %s: Phonic is not asked and nothing is queued", async (_name, how, tenant) => {
    const conv = conversationId();
    atPhonicWith(conv, how);
    deletedBy(conv, tenant);
    expect(await pass()).toEqual([]);
    expect(db.jobs()).toEqual([]);
  });

  it("reconciliation cannot read whose agent it is: the cursor stays, and the next pass asks Phonic", async () => {
    const conv = conversationId();
    atPhonicWith(conv, "words");
    deletedBy(conv);
    db.broken.add("agents");
    const saved: Array<{ cursorAt: Date | null; result: string }> = [];
    await pass(saved);
    expect(saved).toEqual([{ cursorAt: null, result: "enqueue_failed" }]);
    expect(db.jobs()).toEqual([]);
    db.broken.clear();
    await pass();
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it("reconciliation, deleted while the call still runs: only its id is parked, to be read again", async () => {
    const conv = conversationId();
    atPhonicWith(conv, "none", null);
    deletedBy(conv);
    expect(await pass()).toEqual([`reconcile.recheck:${conv}`]);
    expect(db.jobs()).toEqual([]);
  });

  describe("a refusal's event that ends dead reaches staff", () => {
    const once = (conv: string) => [`recording_refusal_not_saved:${OUT}:${conv}`];

    it("after its last try", async () => {
      const conv = conversationId();
      db.failing.apply_call_snapshot = "XX000";
      await arrive(conv, "words");
      for (let i = 0; i < 7; i += 1) await (i === 0 ? drain() : retry());
      expect(db.alerts).toEqual([]);
      expect(await retry()).toMatchObject({ dead: 1 });
      expect(db.alerts).toMatchObject([{ p_kind: "recording_refusal_not_saved", p_tenant_id: OUT, p_dedupe_key: once(conv)[0] }]);
    });

    it("told before the last try runs, so a crash in it is not silent", async () => {
      const conv = conversationId();
      await arrive(conv, "tool");
      events()[0]!.attempts = 7;
      let told: unknown[] = [];
      db.onRefuse = () => void (told = alertKeys());
      await drain();
      expect(told).toEqual(once(conv));
    });

    it("at once when no further try follows", async () => {
      const conv = conversationId();
      db.failing.apply_call_snapshot = "P0002";
      await arrive(conv, "words");
      expect(await drain()).toMatchObject({ dead: 1 });
      expect(alertKeys()).toEqual(once(conv));
    });

    it("when the delete of a deleted conversation can never be queued", async () => {
      const conv = conversationId();
      deletedBy(conv);
      await arrive(conv, "words");
      db.broken.add("webhook_inbox:write");
      for (let i = 0; i < 8; i += 1) await (i === 0 ? drain() : retry());
      expect(events()).toMatchObject([{ state: "dead" }]);
      expect(alertKeys()).toEqual(once(conv));
    });

    it("an event with no refusal that ends dead raises none of these", async () => {
      const conv = conversationId();
      db.failing.apply_call_snapshot = "P0002";
      await arrive(conv, "none");
      expect(await drain()).toMatchObject({ dead: 1 });
      expect(db.alerts).toEqual([]);
    });
  });
});

describe("Q137: a holding-line call of a business in service keeps its row and no content", () => {
  beforeEach(() => void (db.follows = true));
  const SAID = "zebra-umbrella";
  const DANGER = `I smell gas ${SAID}.`;
  const drain = () => processInboxBatch({}, asClient());
  const jobKeys = () => db.jobs().map((r) => r.dedupe_key);

  /** The holding-line call as Phonic lists it: the caller's words and a summary are there. */
  function listed(conv: string, over: { words?: string; endedAgoMs?: number; postCall?: boolean } = {}) {
    const c = fakeConversation({ id: conv, agentId: "agent_out", projectId: "proj_1", startedAt: new Date(Date.now() - 3600_000), endedAgoMs: over.endedAgoMs, postCall: over.postCall, greeting: HOLDING_GREETING });
    c.summary = `SYNTHETIC ${SAID}`;
    if (over.postCall !== false) c.items[1]!.post_call_transcript = over.words ?? DANGER;
    phonic.add(c);
    return c;
  }
  const reconciledRow = (conv: string, prefix = "reconcile.ended:", c = listed(conv)) =>
    db.tables.webhook_inbox!.push({ id: db.tables.webhook_inbox!.length + 1, provider: "phonic", dedupe_key: `${prefix}${conv}`, event_type: "conversation.reconciled", lane: "reconcile", state: "pending", attempts: 0, max_attempts: 8, payload: buildReconciledPayload(c) });

  function expectBare(conv: string) {
    expect(db.tables.calls).toMatchObject([
      { tenant_id: OUT, provider_conversation_id: conv, caller_e164: "+15550100001", consent_state: "unknown", recording_state: "none", summary: null, turns: [], has_full_snapshot: true },
    ]);
    expect(db.tables.calls![0]!.started_at).toEqual(expect.any(String));
    expect(JSON.stringify(db.tables.calls)).not.toContain(SAID);
  }

  /** The state every later reading below starts from. */
  async function stored() {
    const conv = conversationId();
    listed(conv);
    await deliver(conv, "agent_out", DANGER);
    await drain();
    return conv;
  }

  it.each([
    ["webhook", async (conv: string) => void (await deliver(conv, "agent_out", DANGER))],
    ["reconciliation", async (conv: string) => void reconciledRow(conv)],
  ])("%s: the number, the time and the urgent flag stay; no words, summary, audio or refusal", async (_path, arrive) => {
    const conv = conversationId();
    await arrive(conv);
    expect(await drain()).toMatchObject({ processed: 1 });
    expectBare(conv);
    expect(db.tables.conversation_intents).toEqual([{ tenant_id: OUT, provider_conversation_id: conv, kind: "urgent", reason: "gas_smell" }]);
    expect(db.tables.service_held_calls).toEqual([]);
    expect(db.jobs()).toMatchObject([{ dedupe_key: `recording.forget:${conv}`, event_type: "recording.copy", max_attempts: 50 }]);
    expect(db.jobs()[0]!.payload).toEqual({ tenant_id: OUT, call_id: CALL, conversation_id: conv, forget: true });
  });

  it.each(["in service", "lapsed"])("a call in which a tool ran is the receptionist's (%s): stored in full, never deleted at Phonic", async (state) => {
    if (state === "lapsed") db.lapse();
    const conv = conversationId();
    db.tables.tool_calls!.push({ id: "tool-row", tenant_id: OUT, provider_conversation_id: conv });
    await deliver(conv, "agent_out", DANGER);
    await drain();
    expect(JSON.stringify(db.tables.calls)).toContain(SAID);
    expect(jobKeys()).toEqual([`recording.copy:${conv}`]);
  });

  it("the tool calls cannot be read: the row is retried and nothing is stripped or deleted", async () => {
    const conv = conversationId();
    db.broken.add("tool_calls");
    await deliver(conv, "agent_out", DANGER);
    await drain();
    expect(db.tables.calls).toEqual([]);
    expect(db.jobs()).toEqual([]);
  });

  it("Phonic is asked once, after the settle window, and the row is still there", async () => {
    const conv = await stored();
    expect(await runJobs(14 * 60_000)).toMatchObject({ claimed: 0 });
    expect(await runJobs(2 * 60_000)).toMatchObject({ claimed: 1, discarded: 1 });
    await runJobs();
    expect(deletes()).toEqual([conv]);
    expectBare(conv);
  });

  it("the reconciled row, the analysis event and later listings bring nothing back, and ask Phonic once", async () => {
    const conv = await stored();
    reconciledRow(conv);
    await deliverOther(conv, "conversation.analysis");
    expect(await drain()).toMatchObject({ processed: 2 });
    listed(conv, { endedAgoMs: 1000 });
    expect(await pass()).toEqual([`reconcile.recheck:${conv}`]);
    listed(conv);
    expect(await pass()).toEqual([]);
    expectBare(conv);
    expect(jobKeys()).toEqual([`recording.forget:${conv}`]);
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it("a first reading with the better words still missing keeps none either, and the delete waits for the repair look", async () => {
    const conv = conversationId();
    reconciledRow(conv, "reconcile.ended:", listed(conv, { postCall: false }));
    await drain();
    expect(db.tables.calls).toMatchObject([{ summary: null, turns: [], recording_state: "none" }]);
    expect(db.tables.conversation_intents).toEqual([]);
    expect(await runJobs(119 * 60_000)).toMatchObject({ claimed: 0 });
    reconciledRow(conv, "reconcile.repair:");
    await drain();
    expectBare(conv);
    expect(db.tables.conversation_intents).toMatchObject([{ kind: "urgent" }]);
    expect(jobKeys()).toEqual([`recording.forget:${conv}`]);
    await runJobs(2 * 60_000);
    expect(deletes()).toEqual([conv]);
  });

  it("Q178: Phonic never lists a spoken line, not even the greeting: it is still asked to delete", async () => {
    const conv = conversationId();
    const silent = { ...listed(conv), items: [] };
    reconciledRow(conv, "reconcile.ended:", silent);
    await drain();
    reconciledRow(conv, "reconcile.repair:", silent);
    await drain();
    await runJobs(3 * 3_600_000);
    expect(deletes()).toEqual([conv]);
  });

  it.each([
    ["no later reading", false],
    ["then the full webhook", true],
  ])("Q178: the owner deletes the customer after a partial reading, %s: Phonic is asked once", async (_name, late) => {
    const conv = conversationId();
    reconciledRow(conv, "reconcile.ended:", listed(conv, { postCall: false }));
    await drain();
    db.tables.calls!.length = 0;
    db.tables.deleted_conversations!.push({ tenant_id: OUT, provider: "phonic", provider_conversation_id: conv });
    if (late) await deliver(conv, "agent_out", DANGER);
    await drain();
    await runJobs(3 * 3_600_000);
    expect(deletes()).toEqual([conv]);
    expect(db.tables.calls).toEqual([]);
  });

  it("Q178: the owner deletes the customer while the rest of the reading fails: Phonic is still asked", async () => {
    const conv = conversationId();
    db.failing.link_call_contact = "40001";
    await deliver(conv, "agent_out", DANGER);
    expect(await drain()).toMatchObject({ retried: 1 });
    db.tables.calls!.length = 0;
    db.tables.deleted_conversations!.push({ tenant_id: OUT, provider: "phonic", provider_conversation_id: conv });
    expect(jobKeys()).toEqual([`recording.forget:${conv}`]);
  });

  it.each(["urgent_intent_check_service", "link_conversation_artifacts_service"])("Q178: the safety alert is not saved (%s fails): Phonic is not asked to delete the only copy of the words", async (step) => {
    const conv = conversationId();
    db.failing[step] = "XX000";
    await deliver(conv, "agent_out", DANGER);
    expect(await drain()).toMatchObject({ retried: 1 });
    expect(jobKeys()).toEqual([]);
  });

  it("Q178: a reading of a call that has not ended asks for no delete", async () => {
    const conv = conversationId();
    reconciledRow(conv, "reconcile.ended:", { ...listed(conv, { postCall: false }), ended_at: null });
    expect(await drain()).toMatchObject({ processed: 1 });
    expect(jobKeys()).toEqual([]);
  });

  it("a late copy job fetches no audio", async () => {
    const conv = await stored();
    db.tables.webhook_inbox!.push({ id: 90, provider: "phonic", dedupe_key: `recording.copy:${conv}`, event_type: "recording.copy", lane: "job", state: "pending", attempts: 0, max_attempts: 8, payload: { tenant_id: OUT, call_id: CALL, conversation_id: conv } });
    expect(await runJobs(0)).toMatchObject({ claimed: 1, skipped: 1 });
    expect(phonic.calls).toEqual([]);
    expectBare(conv);
  });

  describe("Q178: a conversation deleted at Phonic, in reconciliation", () => {
    /** Phonic no longer lists the conversation, and GET still answers for it (whether it does is not documented). */
    const hide = (conv: string) => {
      const answer = listed(conv);
      const list = phonic.listConversations.bind(phonic);
      phonic.listConversations = async (query) => {
        const page = await list(query);
        return page.ok ? { ok: true, data: { ...page.data, conversations: page.data.conversations.filter((c) => c.id !== conv) } } : page;
      };
      return answer;
    };
    const slice = async () => {
      const saved: Array<{ cursorAt: Date | null; result: string }> = [];
      expect(await pass(saved)).toEqual([]);
      return saved[0];
    };
    const arrived = async (words = DANGER) => {
      const conv = conversationId();
      reconciledRow(conv, "reconcile.ended:", listed(conv, { words }));
      await drain();
      return conv;
    };

    it.each([
      ["a holding-line call Phonic answers 404 for", DANGER, false],
      ["a holding-line call Phonic still answers for", DANGER, true],
      ["a refused call Phonic still answers for", "Please don't record me.", true],
    ])("%s does not hold the slice", async (_name, words, answers) => {
      const conv = await arrived(words);
      await runJobs();
      expect(deletes()).toEqual([conv]);
      if (answers) hide(conv);
      expect(await slice()).toMatchObject({ result: "ok", cursorAt: expect.any(Date) });
      expect(db.alerts).toEqual([]);
    });

    it("a call whose delete has not run yet still holds a listing that misses it", async () => {
      hide(await arrived());
      expect(await slice()).toEqual({ result: "listing_mismatch", cursorAt: null });
    });

    it("a second call we hold still proves that the listing missed something", async () => {
      const conv = await arrived();
      await runJobs();
      const kept = conversationId();
      db.tables.calls!.push({ ...db.tables.calls![0], id: "kept", provider_conversation_id: kept });
      hide(conv);
      hide(kept);
      expect(await slice()).toEqual({ result: "listing_mismatch", cursorAt: null });
    });

    it("what we deleted cannot be read: the slice stays open", async () => {
      await arrived();
      await runJobs();
      db.broken.add("webhook_inbox");
      expect(await slice()).toEqual({ result: "held_check_failed", cursorAt: null });
    });
  });

  it.each([
    ["in the call's own event", true],
    ["first read by reconciliation", false],
  ])("the caller also said no, %s: refused, and still one delete", async (_when, atOnce) => {
    const conv = conversationId();
    const no = `Please don't record me. ${SAID}`;
    listed(conv, { words: no });
    await deliver(conv, "agent_out", atOnce ? no : DANGER);
    await drain();
    if (!atOnce) await pass();
    expect(db.tables.calls).toMatchObject([{ consent_state: "refused", recording_state: "withheld", summary: null, turns: [] }]);
    expect(jobKeys()).toEqual([`recording.forget:${conv}`]);
    await runJobs();
    expect(deletes()).toEqual([conv]);
  });

  it.each([
    ["the receptionist's greeting", RECEPTIONIST],
    ["no greeting", null],
  ])("%s: stored in full, copied and not deleted, as before", async (_name, greeting) => {
    const conv = conversationId();
    await deliver(conv, "agent_out", DANGER, greeting);
    await drain();
    expect(db.tables.calls).toMatchObject([{ recording_state: "pending", summary: expect.any(String) }]);
    expect(JSON.stringify(db.tables.calls![0]!.turns)).toContain(SAID);
    expect(jobKeys()).toEqual([`recording.copy:${conv}`]);
  });

  it("a delete request that cannot be queued retries the event", async () => {
    const conv = conversationId();
    await deliver(conv, "agent_out", DANGER);
    db.broken.add("webhook_inbox:write");
    expect(await drain()).toMatchObject({ processed: 0, retried: 1 });
  });
});
