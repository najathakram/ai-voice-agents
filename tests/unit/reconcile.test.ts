import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  ENDED_KEY_PREFIX,
  RECHECK_KEY_PREFIX,
  SLICE_MS,
  runReconcile,
  supabaseReconcileStore,
  type QueueRow,
  type RecheckJob,
  type ReconcileStore,
  type SyncState,
} from "@/modules/calls/reconcile";
import type { ConversationPage, ListConversationsQuery, PhonicConversation, PhonicResult } from "@/integrations/phonic/client";
import { HOLDING_GREETING } from "@/modules/receptionist/holding-lines";
import { FakePhonic, fakeConversation } from "../support/fake-phonic";

const PROJECT = "proj_unit";
const AGENT = "agent_unit";
const NOW = new Date("2026-12-11T12:00:00.000Z");
const SLICE_START = new Date(NOW.getTime() - 2 * SLICE_MS);

/** The database side, in memory: the queue keyed like the real unique key, the saved cursor, the lease. */
class MemStore implements ReconcileStore {
  readonly queue = new Map<string, QueueRow>();
  readonly state = new Map<string, SyncState>();
  readonly fullCalls = new Set<string>();
  agents: Array<{ projectId: string; projectName?: string | null; providerAgentId: string }> = [{ projectId: PROJECT, providerAgentId: AGENT }];
  repair: string[] = [];
  held: string | null = null;
  heldFails = false;
  lastResult = "";
  lastUnmapped: number | undefined;
  readonly unmappedBy = new Map<string, number | undefined>();
  private leased: string | null = null;

  async acquireLease() {
    if (this.leased) return null;
    this.leased = "lease-token";
    return this.leased;
  }
  async releaseLease() {
    this.leased = null;
  }
  async mappedAgents() {
    return this.agents;
  }
  async getState(projectId: string) {
    return this.state.get(projectId) ?? null;
  }
  async saveState(projectId: string, state: SyncState, result: string, unmapped?: number) {
    this.state.set(projectId, state);
    this.unmappedBy.set(projectId, unmapped);
    this.lastResult = result;
    this.lastUnmapped = unmapped;
  }
  async heldInSlice() {
    if (this.heldFails) throw new Error("db down");
    return this.held;
  }
  async hasFullCall(id: string) {
    return this.fullCalls.has(id);
  }
  fillSummary: ReconcileStore["fillSummary"] = async () => {};
  saveRefusal: ReconcileStore["saveRefusal"] = async () => {};
  async enqueueIfAbsent(row: QueueRow) {
    if (this.queue.has(row.dedupeKey)) return "exists" as const;
    this.queue.set(row.dedupeKey, row);
    return "inserted" as const;
  }
  async claimRechecks(): Promise<RecheckJob[]> {
    return [];
  }
  settleRecheck: ReconcileStore["settleRecheck"] = async () => {};
  async repairCandidates() {
    return this.repair;
  }
  rows(prefix: string) {
    return [...this.queue.keys()].filter((k) => k.startsWith(prefix));
  }
}

function seeded(store: MemStore): MemStore {
  store.state.set(PROJECT, { sliceStart: SLICE_START, cursorAt: SLICE_START, pageCursor: null, lastRunAt: null });
  return store;
}

function conversationsInSlice(phonic: FakePhonic, count: number, over: Partial<Parameters<typeof fakeConversation>[0]> = {}) {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const c = fakeConversation({
      agentId: AGENT,
      projectId: PROJECT,
      startedAt: new Date(SLICE_START.getTime() + i * 10_000),
      now: NOW,
      ...over,
    });
    phonic.add(c);
    ids.push(c.id);
  }
  return ids;
}

describe("runReconcile", () => {
  it("a 60-conversation slice completes in 3 runs, every row inserted once", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    const ids = conversationsInSlice(phonic, 60);
    const run = () => runReconcile({ store, phonic }, { now: () => NOW });

    const first = await run();
    expect(first.inserted).toBe(25);
    expect(store.state.get(PROJECT)?.sliceStart).toEqual(SLICE_START);
    expect(store.state.get(PROJECT)?.pageCursor).not.toBeNull();

    const second = await run();
    expect(second.inserted).toBe(25);
    expect(store.state.get(PROJECT)?.sliceStart).toEqual(SLICE_START);

    const third = await run();
    expect(third.inserted).toBe(10);
    const after = store.state.get(PROJECT)!;
    expect(after.pageCursor).toBeNull();
    expect(after.cursorAt!.getTime()).toBeGreaterThanOrEqual(SLICE_START.getTime() + SLICE_MS);

    expect(store.rows(ENDED_KEY_PREFIX)).toHaveLength(60);
    expect(new Set(store.rows(ENDED_KEY_PREFIX))).toEqual(new Set(ids.map((id) => `${ENDED_KEY_PREFIX}${id}`)));

    const fourth = await run();
    expect(fourth.inserted).toBe(0);
  });

  it("two runs do not both walk the cursor: the second is skipped", async () => {
    const store = seeded(new MemStore());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    const slow = new (class extends FakePhonic {
      override async listConversations(query: ListConversationsQuery): Promise<PhonicResult<ConversationPage>> {
        entered();
        await gate;
        return super.listConversations(query);
      }
    })();
    conversationsInSlice(slow, 3);

    const firstRun = runReconcile({ store, phonic: slow }, { now: () => NOW });
    await inside;
    const secondRun = await runReconcile({ store, phonic: slow }, { now: () => NOW });
    expect(secondRun.skipped).toBe(true);

    release();
    const first = await firstRun;
    expect(store.queue.size).toBe(3); // one set of rows: the skipped run wrote nothing
    expect(first.skipped).toBe(false);
    expect(first.inserted).toBe(3);
    // The lease is free again afterwards.
    expect((await runReconcile({ store, phonic: slow }, { now: () => NOW })).skipped).toBe(false);
  });

  it("an unmapped agent is skipped and counted, nothing is stored", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    phonic.add(fakeConversation({ agentId: "agent_someone_else", projectId: PROJECT, startedAt: new Date(SLICE_START.getTime() + 1000), now: NOW }));
    const result = await runReconcile({ store, phonic }, { now: () => NOW });
    expect(result.unmapped).toBe(1);
    expect(result.inserted).toBe(0);
    expect(store.queue.size).toBe(0);
    // The slice was still read to the end, so the cursor moves on.
    expect(store.state.get(PROJECT)?.cursorAt!.getTime()).toBeGreaterThanOrEqual(SLICE_START.getTime() + SLICE_MS);
  });

  it("the list call sends the project NAME when the agent has one, and matches conversations by the project ID (P51)", async () => {
    const store = seeded(new MemStore());
    store.agents = [{ projectId: PROJECT, projectName: "main", providerAgentId: AGENT }];
    const phonic = new FakePhonic();
    conversationsInSlice(phonic, 2);
    const result = await runReconcile({ store, phonic }, { now: () => NOW });
    const projects = phonic.calls.filter((c) => c.op === "list").map((c) => c.project);
    expect(projects.length).toBeGreaterThan(0);
    expect(new Set(projects)).toEqual(new Set(["main"]));
    expect(result.inserted).toBe(2);
    expect(result.unmapped).toBe(0);
    const plain = seeded(new MemStore());
    const again = new FakePhonic();
    conversationsInSlice(again, 1);
    await runReconcile({ store: plain, phonic: again }, { now: () => NOW });
    expect(again.calls.find((c) => c.op === "list")?.project).toBe(PROJECT);
  });

  it("a listing that ignores the project parameter does not move the cursor", async () => {
    const store = seeded(new MemStore());
    const heldConv = fakeConversation({ agentId: AGENT, projectId: PROJECT, startedAt: new Date(SLICE_START.getTime() + 1000), now: NOW });
    store.held = heldConv.id; // we hold a call of this project in the slice, and Phonic still has it
    const ignoring = new (class extends FakePhonic {
      override async listConversations(): Promise<PhonicResult<ConversationPage>> {
        return { ok: true, data: { conversations: [], nextCursor: null } };
      }
    })();
    ignoring.add(heldConv);
    const result = await runReconcile({ store, phonic: ignoring }, { now: () => NOW });
    expect(result.errors).toBe(1);
    expect(store.state.get(PROJECT)?.sliceStart).toEqual(SLICE_START);
    expect(store.lastResult).toBe("listing_mismatch");
    // With nothing held in the slice, an empty page is just an empty slice.
    store.held = null;
    await runReconcile({ store, phonic: ignoring }, { now: () => NOW });
    expect(store.state.get(PROJECT)?.cursorAt!.getTime()).toBeGreaterThanOrEqual(SLICE_START.getTime() + SLICE_MS);
  });

  it("a slice that matched in an earlier run is remembered, and one that did not is still checked (N1)", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    conversationsInSlice(phonic, 30);
    await runReconcile({ store, phonic }, { now: () => NOW });
    expect(store.state.get(PROJECT)?.pageCursor).not.toBeNull();
    expect(store.state.get(PROJECT)?.sliceMatched).toBe(true);

    // A cursor in the middle of a slice whose pages never showed the project is not proof of a match.
    const other = seeded(new MemStore());
    other.state.set(PROJECT, { sliceStart: SLICE_START, cursorAt: SLICE_START, pageCursor: "conv_x", sliceMatched: false, lastRunAt: null });
    other.held = "conv_held";
    const empty = new (class extends FakePhonic {
      override async listConversations(): Promise<PhonicResult<ConversationPage>> {
        return { ok: true, data: { conversations: [], nextCursor: null } };
      }
    })();
    empty.add(fakeConversation({ id: "conv_held", agentId: AGENT, projectId: PROJECT, startedAt: SLICE_START, now: NOW }));
    await runReconcile({ store: other, phonic: empty }, { now: () => NOW });
    expect(other.lastResult).toBe("listing_mismatch");
    expect(other.state.get(PROJECT)?.sliceStart).toEqual(SLICE_START);
  });

  it("a held-call check that fails keeps the slice open (N2)", async () => {
    const store = seeded(new MemStore());
    store.heldFails = true;
    const result = await runReconcile({ store, phonic: new FakePhonic() }, { now: () => NOW });
    expect(result.errors).toBe(1);
    expect(store.lastResult).toBe("held_check_failed");
    expect(store.state.get(PROJECT)?.sliceStart).toEqual(SLICE_START);
  });

  it("a held call that Phonic no longer has does not hold the slice open (N3)", async () => {
    const store = seeded(new MemStore());
    store.held = "conv_deleted_at_provider";
    const result = await runReconcile({ store, phonic: new FakePhonic() }, { now: () => NOW });
    expect(result.errors).toBe(0);
    expect(store.lastResult).toBe("listing_mismatch_gone");
    expect(store.state.get(PROJECT)?.cursorAt!.getTime()).toBeGreaterThanOrEqual(SLICE_START.getTime() + SLICE_MS);
  });

  it("the unmapped count is kept per project (N4)", async () => {
    const store = seeded(new MemStore());
    store.agents.push({ projectId: "proj_two", providerAgentId: "agent_two" });
    store.state.set("proj_two", { sliceStart: SLICE_START, cursorAt: SLICE_START, pageCursor: null, sliceMatched: false, lastRunAt: null });
    const phonic = new FakePhonic();
    phonic.add(fakeConversation({ agentId: "agent_other", projectId: PROJECT, startedAt: new Date(SLICE_START.getTime() + 1000), now: NOW }));
    phonic.add(fakeConversation({ agentId: "agent_two", projectId: "proj_two", startedAt: new Date(SLICE_START.getTime() + 2000), now: NOW }));
    await runReconcile({ store, phonic }, { now: () => NOW });
    expect(store.unmappedBy.get(PROJECT)).toBe(1);
    expect(store.unmappedBy.get("proj_two")).toBe(0);
  });

  it("the unmapped count is saved with the cursor", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    phonic.add(fakeConversation({ agentId: "agent_other", projectId: PROJECT, startedAt: new Date(SLICE_START.getTime() + 1000), now: NOW }));
    await runReconcile({ store, phonic }, { now: () => NOW });
    expect(store.lastUnmapped).toBe(1);
  });

  it("an in-progress conversation is parked as a recheck job, not queued under the ended key", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    const [id] = conversationsInSlice(phonic, 1, { endedAgoMs: null });
    const result = await runReconcile({ store, phonic }, { now: () => NOW });
    expect(result.parked).toBe(1);
    expect(store.rows(ENDED_KEY_PREFIX)).toHaveLength(0);
    expect(store.queue.get(`${RECHECK_KEY_PREFIX}${id}`)).toMatchObject({ lane: "job", eventType: "reconcile.recheck" });
    expect(store.queue.get(`${RECHECK_KEY_PREFIX}${id}`)?.payload).toEqual({ conversation_id: id });
  });

  it("a call that ended inside the settle window is parked, one that ended 20 minutes ago is queued", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    const [fresh] = conversationsInSlice(phonic, 1, { endedAgoMs: 5 * 60_000 });
    const old = fakeConversation({ agentId: AGENT, projectId: PROJECT, startedAt: new Date(SLICE_START.getTime() + 60_000), now: NOW, endedAgoMs: 20 * 60_000 });
    phonic.add(old);
    await runReconcile({ store, phonic }, { now: () => NOW });
    expect(store.queue.has(`${RECHECK_KEY_PREFIX}${fresh}`)).toBe(true);
    expect(store.queue.has(`${ENDED_KEY_PREFIX}${old.id}`)).toBe(true);
    expect(store.queue.get(`${ENDED_KEY_PREFIX}${old.id}`)?.lane).toBe("reconcile");
    expect(store.queue.get(`${ENDED_KEY_PREFIX}${old.id}`)?.eventType).toBe("conversation.reconciled");
  });

  it("the first run only records deploy time: no listing, no history backfill", async () => {
    const store = new MemStore();
    const phonic = new FakePhonic();
    conversationsInSlice(phonic, 5);
    const result = await runReconcile({ store, phonic }, { now: () => NOW });
    expect(result.inserted).toBe(0);
    expect(phonic.listCount()).toBe(0);
    expect(store.state.get(PROJECT)?.sliceStart).toEqual(NOW);
  });

  it("a conversation we already hold in full is not queued again", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    const [id] = conversationsInSlice(phonic, 1);
    store.fullCalls.add(id!);
    const result = await runReconcile({ store, phonic }, { now: () => NOW });
    expect(result.alreadyHave).toBe(1);
    expect(store.queue.size).toBe(0);
  });

  it("Q124: the greeting the call was answered with goes to the store, from the listing and from a recheck", async () => {
    const seen: Array<[string, string | null | undefined]> = [];
    const phonic = new FakePhonic();
    const [listed] = conversationsInSlice(phonic, 1, { greeting: "Listed greeting." });
    const parked = fakeConversation({ agentId: AGENT, projectId: PROJECT, startedAt: new Date(SLICE_START.getTime() - SLICE_MS), now: NOW, greeting: "Rechecked greeting." });
    phonic.add(parked);
    const store = seeded(
      new (class extends MemStore {
        private jobs: RecheckJob[] = [{ id: 1, claimToken: "t", conversationId: parked.id }];
        override async hasFullCall(id: string, _agent?: string, greeting?: string | null) {
          seen.push([id, greeting]);
          return true;
        }
        override async claimRechecks() {
          return this.jobs.splice(0, 1);
        }
      })(),
    );
    await runReconcile({ store, phonic }, { now: () => NOW });
    expect(seen).toEqual([
      [parked.id, "Rechecked greeting."],
      [listed, "Listed greeting."],
    ]);
  });

  it("a failed listing keeps the cursor where it was", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    conversationsInSlice(phonic, 2);
    phonic.failNext("rate_limited");
    const result = await runReconcile({ store, phonic }, { now: () => NOW });
    expect(result.errors).toBe(1);
    expect(store.state.get(PROJECT)?.sliceStart).toEqual(SLICE_START);
    const again = await runReconcile({ store, phonic }, { now: () => NOW });
    expect(again.inserted).toBe(2);
  });

  it("the stored payload never carries the provider audio link", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    conversationsInSlice(phonic, 1);
    await runReconcile({ store, phonic }, { now: () => NOW });
    const [row] = [...store.queue.values()];
    expect(JSON.stringify(row)).not.toContain("https://");
  });

  it("the repair pass fetches a stuck call once and queues it under its own key", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    const c: PhonicConversation = fakeConversation({ agentId: AGENT, projectId: PROJECT, startedAt: new Date(NOW.getTime() - 3 * 3600_000), now: NOW });
    phonic.add(c);
    store.repair = [c.id];
    await runReconcile({ store, phonic }, { now: () => NOW });
    expect(phonic.getCount(c.id)).toBe(1);
    expect(store.queue.has(`reconcile.repair:${c.id}`)).toBe(true);
  });
});

/** The two tables `fillSummary` touches, with the filters applied like the database does. */
function callsDb(rows: Array<Record<string, unknown>>) {
  return {
    from(table: string) {
      let found = table === "agents" ? [{ provider: "phonic", provider_agent_id: AGENT, tenant_id: "tenant_unit" }] : rows;
      let patch: Record<string, unknown> | null = null;
      const keep = (test: (r: Record<string, unknown>) => boolean) => ((found = found.filter(test)), q);
      const q = {
        select: () => q,
        update: (values: Record<string, unknown>) => ((patch = values), q),
        eq: (c: string, v: unknown) => keep((r) => r[c] === v),
        is: (c: string, v: unknown) => keep((r) => r[c] === v),
        neq: (c: string, v: unknown) => keep((r) => r[c] !== v),
        maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
        then: (ok: (v: unknown) => void) => {
          if (patch) for (const row of found) Object.assign(row, patch);
          ok({ data: null, error: null });
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

describe("Q176: a summary Phonic wrote after the call was stored", () => {
  const SUMMARY = "SYNTHETIC: caller asked about a callback.";

  async function reconcileHeld(row: Record<string, unknown>, change: (c: PhonicConversation) => void = () => {}) {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    const conversation = fakeConversation({ agentId: AGENT, projectId: PROJECT, startedAt: SLICE_START, now: NOW });
    change(conversation);
    phonic.add(conversation);
    const id = conversation.id;
    store.fullCalls.add(id);
    const call = { tenant_id: "tenant_unit", provider: "phonic", provider_conversation_id: id, summary: null, consent_state: "unknown", recording_state: "available", ...row };
    const other = { ...call, provider_conversation_id: "conv_other", summary: null };
    store.fillSummary = supabaseReconcileStore(callsDb([call, other])).fillSummary;
    const result = await runReconcile({ store, phonic }, { now: () => NOW });
    expect(result.errors).toBe(0);
    expect(other.summary).toBeNull(); // never another call of the same business
    return call.summary;
  }

  it("is stored on a held call that has none", async () => {
    expect(await reconcileHeld({})).toBe(SUMMARY);
  });

  it("is stored without a credential it repeats", async () => {
    const secret = `00000000-0000-4000-8000-000000000001.${"S".repeat(43)}`;
    expect(await reconcileHeld({}, (c) => void (c.summary = `Said Bearer ${secret}`))).not.toContain(secret);
  });

  it("never replaces a stored summary", async () => {
    expect(await reconcileHeld({ summary: "Stored." })).toBe("Stored.");
  });

  it.each([
    ["a refused recording", { consent_state: "refused" }],
    ["a deleted call", { recording_state: "deleted" }],
    ["another business's call", { tenant_id: "tenant_other" }],
  ])("is not written for %s", async (_what, row) => {
    expect(await reconcileHeld(row)).toBeNull();
  });

  it("is not written when what was read holds a refusal", async () => {
    const refusal = (c: PhonicConversation) => void (c.items[1]!.post_call_transcript = "Please don't record me.");
    expect(await reconcileHeld({}, refusal)).toBeNull();
  });

  it("Q137: is not written on a call the holding line answered", async () => {
    expect(await reconcileHeld({ recording_state: "none" }, (c) => void (c.welcome_message = HOLDING_GREETING))).toBeNull();
  });

  it("writes nothing for an empty summary", async () => {
    expect(await reconcileHeld({}, (c) => void (c.summary = "  "))).toBeNull();
  });

  it("a held call that ended moments ago without one is looked at again after the settle time", async () => {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    const conversation = fakeConversation({ agentId: AGENT, projectId: PROJECT, startedAt: SLICE_START, now: NOW, endedAgoMs: 1000 });
    conversation.summary = null;
    phonic.add(conversation);
    const id = conversation.id;
    store.fullCalls.add(id);
    await runReconcile({ store, phonic }, { now: () => NOW });
    expect(store.rows(RECHECK_KEY_PREFIX)).toEqual([`${RECHECK_KEY_PREFIX}${id}`]);
    expect(store.rows(ENDED_KEY_PREFIX)).toHaveLength(0);
  });
});

describe("Q177: a refusal first read after the call was stored", () => {
  const WORDS = "Please don't record me.";

  /** A stored call, and a later reading of it. `refuse` answers each save: null, or the database's error code. */
  function held(row: Record<string, unknown> = {}, opts: { refuse?: Array<string | null>; endedAgoMs?: number; tool?: boolean; says?: string } = {}) {
    const store = seeded(new MemStore());
    const phonic = new FakePhonic();
    const conversation = fakeConversation({ agentId: AGENT, projectId: PROJECT, startedAt: SLICE_START, now: NOW, endedAgoMs: opts.endedAgoMs });
    if (opts.tool) conversation.items[0]!.tool_calls = [{ tool: { name: "decline_recording_ab12" } }];
    else conversation.items[1]!.post_call_transcript = opts.says ?? WORDS;
    phonic.add(conversation);
    const id = conversation.id;
    store.fullCalls.add(id);
    const rows = [{ id: "call_1", tenant_id: "tenant_unit", provider: "phonic", provider_conversation_id: id, summary: null, consent_state: "unknown", recording_state: "available", ...row }];
    const saves: unknown[] = [];
    const alerts: unknown[] = [];
    const deletes: unknown[] = [];
    const answers = [...(opts.refuse ?? [])];
    const calls = callsDb(rows);
    const db = {
      from: (table: string) => (table === "webhook_inbox" ? { upsert: async (v: unknown) => (deletes.push(v), { error: null }) } : calls.from(table)),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn !== "recording_refuse_service") return (alerts.push(args), { data: null, error: null });
        saves.push(args);
        const code = answers.shift() ?? null;
        return { data: null, error: code ? { code } : null };
      },
    } as unknown as SupabaseClient;
    const real = supabaseReconcileStore(db);
    store.saveRefusal = real.saveRefusal;
    store.fillSummary = real.fillSummary;
    const run = () => runReconcile({ store, phonic }, { now: () => NOW });
    return { store, id, conversation, run, saves, alerts, deletes };
  }

  it.each([
    ["their words", {}, "words"],
    ["a decline tool call", { tool: true }, "tool"],
  ])("is saved, from %s", async (_what, opts, source) => {
    const t = held({}, opts);
    expect((await t.run()).errors).toBe(0);
    expect(t.saves).toEqual([{ p_tenant_id: "tenant_unit", p_conversation_id: t.id, p_source: source }]);
  });

  it.each([
    ["an already refused call", { consent_state: "refused" }],
    ["a deleted call", { recording_state: "deleted" }],
    ["another business's call", { tenant_id: "tenant_other" }],
    ["a conversation with no stored call (held, deleted)", { provider_conversation_id: "conv_other" }],
  ])("is not saved for %s", async (_what, row) => {
    const t = held(row);
    expect((await t.run()).errors).toBe(0);
    expect(t.saves).toEqual([]);
  });

  it("nothing is saved for a reading with no refusal", async () => {
    const t = held({}, { says: "Do you record the calls?" });
    await t.run();
    expect(t.saves).toEqual([]);
  });

  it("a save that fails tells staff and is left to a recheck, so the listing goes on for the other calls", async () => {
    const t = held({}, { refuse: ["XX000"] });
    expect((await t.run()).errors).toBe(1);
    expect(t.alerts).toHaveLength(1);
    expect(t.store.rows(RECHECK_KEY_PREFIX)).toEqual([`${RECHECK_KEY_PREFIX}${t.id}`]);
    expect(t.store.state.get(PROJECT)?.sliceStart).not.toEqual(SLICE_START);
  });

  it("a no that only the recheck shows is saved", async () => {
    const t = held({}, { says: "hi i need a callback", endedAgoMs: 1000 });
    await t.run();
    expect(t.saves).toEqual([]);
    t.conversation.items[1]!.post_call_transcript = WORDS;
    t.conversation.ended_at = SLICE_START.toISOString();
    const due = [{ id: 1, claimToken: "claim", conversationId: t.id }];
    t.store.claimRechecks = async () => due.splice(0, 1);
    await t.run();
    expect(t.saves).toEqual([{ p_tenant_id: "tenant_unit", p_conversation_id: t.id, p_source: "words" }]);
  });

  it("a save that fails on a recheck leaves the recheck to be retried", async () => {
    const t = held({}, { refuse: ["XX000"] });
    const settled: unknown[] = [];
    const due = [{ id: 1, claimToken: "claim", conversationId: t.id }];
    t.store.claimRechecks = async () => due.splice(0, 1);
    t.store.settleRecheck = async (_job, outcome) => void settled.push(outcome);
    t.store.state.clear(); // no listing this run
    await t.run();
    expect(settled).toEqual([{ done: false, error: "enqueue_failed" }]);
  });

  it("a call deleted as the save ran: only Phonic's copy is asked to go", async () => {
    const t = held({}, { refuse: ["P0005"] });
    expect((await t.run()).errors).toBe(0);
    expect(t.alerts).toEqual([]);
    expect(t.deletes).toMatchObject([{ dedupe_key: `recording.unkept:${t.id}`, payload: { tenant_id: "tenant_unit", refused: "words" } }]);
  });

  it("an unsettled stored call is read again even with a summary, as its better words may not be written yet", async () => {
    const t = held({}, { says: "hi i need a callback", endedAgoMs: 1000 });
    await t.run();
    expect(t.store.rows(RECHECK_KEY_PREFIX)).toEqual([`${RECHECK_KEY_PREFIX}${t.id}`]);
  });
});
