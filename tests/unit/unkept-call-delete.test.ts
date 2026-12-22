import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailProvider } from "@/integrations/email/provider";
import { runPlatformAlertEmails } from "@/modules/billing/platform-alerts";
import { HOLDING_GREETING } from "@/modules/receptionist/holding-lines";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { fakeConversation, FakePhonic } from "../support/fake-phonic";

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
      { tenant_id: OUT, provider: "phonic", provider_agent_id: "agent_out" },
      { tenant_id: OTHER, provider: "phonic", provider_agent_id: "agent_other" },
    ],
    service_held_calls: [],
    calls: [],
    tool_calls: [],
    deleted_conversations: [],
    webhook_inbox: [],
    conversation_intents: [],
  };
  const db = {
    tables,
    broken: new Set<string>(),
    clock: Date.now(),
    removed: [] as string[],
    alerts: [] as Row[],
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
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), q),
        in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), q),
        limit: (n: number) => ((rows = rows.slice(0, n)), q),
        maybeSingle: async () => answer(rows[0] ?? null),
        then: (ok: (v: unknown) => void) => ok(answer(rows)),
        async upsert(row: Row, options: { onConflict: string; ignoreDuplicates: boolean }) {
          if (db.broken.has(`${table}:write`)) return { error: { message: "down" } };
          expect(options).toEqual({ onConflict: "provider,dedupe_key", ignoreDuplicates: true });
          if (!tables[table]!.some((r) => r.provider === row.provider && r.dedupe_key === row.dedupe_key)) {
            tables[table]!.push({ id: tables[table]!.length + 1, state: "pending", attempts: 0, ...row });
          }
          return { error: null };
        },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      const conv = args.p_conversation_id as string;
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
        tables.webhook_inbox!.push({ id: tables.webhook_inbox!.length + 1, provider: "phonic", dedupe_key: args.p_dedupe_key, event_type: args.p_event_type, payload: args.p_payload, lane: "event", state: "pending", attempts: 0 });
        return { data: "inserted", error: null };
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
        else Object.assign(row, { state: "failed", next_attempt_at: new Date(db.clock + 3_600_000).toISOString(), last_error: args.p_error });
        return { data: name === "inbox_fail" ? "failed" : null, error: null };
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
const { supabaseReconcileStore } = await import("@/modules/calls/reconcile");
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
