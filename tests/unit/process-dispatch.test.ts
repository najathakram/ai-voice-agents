import { beforeEach, describe, expect, it, vi } from "vitest";

// A plain recorder, not vi.fn: a spy that returns a rejected promise is reported by vitest as an unhandled error.
const handler = {
  calls: 0,
  impl: async (): Promise<string | null> => null,
};
const wired = { calls: 0 };
vi.mock("@/modules/billing/wire", () => ({ ensureBillingAlertWired: () => void (wired.calls += 1) }));
vi.mock("@/modules/billing/events", () => {
  class BillingPermanentError extends Error {}
  return {
    BillingPermanentError,
    handleStripeInboxRow: async () => {
      handler.calls += 1;
      return handler.impl();
    },
  };
});

const twilio = { calls: 0, impl: async (): Promise<string | null> => null };
vi.mock("@/modules/texts/inbound", () => {
  class InboundPermanentError extends Error {}
  return {
    InboundPermanentError,
    applyTwilioInboxRow: async () => {
      twilio.calls += 1;
      return twilio.impl();
    },
  };
});

import { BillingPermanentError } from "@/modules/billing/events";
import { InboundPermanentError } from "@/modules/texts/inbound";
import { processInboxBatch } from "@/modules/calls/process";
import { endedPayload } from "../support/phonic-fixtures";
import { fakeConversation } from "../support/fake-phonic";
import { buildReconciledPayload } from "@/integrations/phonic/reconciled";
import { createPhonicClient } from "@/integrations/phonic/client";
import { UNCONFIRMED_BOOKING } from "@/modules/calls/booking-claim";

interface Row {
  id: number;
  provider: string;
  dedupe_key?: string;
  event_type: string;
  payload: unknown;
  claim_token: string;
}

/** Live rows come from lane `event`; lane `reconcile` is empty. inbox_complete answers `completed` (false = fenced). */
function fakeDb(rows: Row[], failState: "failed" | "dead" = "failed", completed = true) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === "inbox_claim") return { data: args.p_lane === "event" ? rows : [], error: null };
      if (name === "inbox_fail") return { data: failState, error: null };
      if (name === "inbox_complete") return { data: completed, error: null };
      return { data: null, error: null };
    }),
  };
  return { db: db as never, calls, of: (n: string) => calls.filter((c) => c.name === n) };
}

const stripeRow = (over: Partial<Row> = {}): Row => ({
  id: 1,
  provider: "stripe",
  event_type: "invoice.paid",
  payload: { v: 1 },
  claim_token: "tok-1",
  ...over,
});

beforeEach(() => {
  handler.calls = 0;
  handler.impl = async () => null;
  twilio.calls = 0;
  wired.calls = 0;
  twilio.impl = async () => null;
});

describe("processInboxBatch provider dispatch", () => {
  it("dispatches a stripe row to the billing handler once instead of dead-lettering it", async () => {
    handler.impl = async () => "tenant-1";
    const { db, of } = fakeDb([stripeRow()]);
    const result = await processInboxBatch({}, db);
    expect(handler.calls).toBe(1);
    expect(of("inbox_complete")[0]?.args).toEqual({ p_id: 1, p_tenant_id: "tenant-1", p_claim_token: "tok-1" });
    expect(of("inbox_fail")).toHaveLength(0);
    expect(result).toMatchObject({ claimed: 1, processed: 1, dead: 0 });
  });

  it("completes a stripe row that is not ours (null tenant) without failing it", async () => {
    handler.impl = async () => null;
    const { db, of } = fakeDb([stripeRow()]);
    await processInboxBatch({}, db);
    expect(of("inbox_complete")[0]?.args).toEqual({ p_id: 1, p_tenant_id: null, p_claim_token: "tok-1" });
  });

  it("dead-letters a row from a provider with no handler as permanent", async () => {
    const { db, of } = fakeDb([stripeRow({ provider: "not-a-provider" })], "dead");
    const result = await processInboxBatch({}, db);
    expect(handler.calls).toBe(0);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "unsupported_provider" });
    expect(result.dead).toBe(1);
  });

  it("does not let an object-prototype name pass as a provider", async () => {
    const { db, of } = fakeDb([stripeRow({ provider: "constructor" })], "dead");
    await processInboxBatch({}, db);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "unsupported_provider" });
  });

  it("fails a stripe row permanently when the handler says no retry can help", async () => {
    handler.impl = async () => {
      throw new BillingPermanentError("client_reference_mismatch");
    };
    const { db, of } = fakeDb([stripeRow()], "dead");
    await processInboxBatch({}, db);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "client_reference_mismatch" });
  });

  it("fails a stripe row transiently when the handler throws an ordinary error", async () => {
    handler.impl = async () => {
      throw new Error("stripe_timeout");
    };
    const { db, of } = fakeDb([stripeRow()]);
    const result = await processInboxBatch({}, db);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: false });
    expect(result.retried).toBe(1);
  });

  it("keeps the phonic path: a phonic row is still parsed by the phonic schema", async () => {
    const { db, of } = fakeDb([{ id: 5, provider: "phonic", event_type: "x", payload: { nope: true }, claim_token: "tok-5" }], "dead");
    await processInboxBatch({}, db);
    expect(handler.calls).toBe(0);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "payload_schema_mismatch" });
  });
});

describe("Stripe rows under the S7 claim-token fence", () => {
  it("carries the claim token into inbox_fail, with no tenant when the handler failed before resolving one", async () => {
    handler.impl = async () => {
      throw new Error("stripe_timeout");
    };
    const { db, of } = fakeDb([stripeRow()]);
    await processInboxBatch({}, db);
    expect(of("inbox_fail")[0]?.args).toEqual({
      p_id: 1,
      p_error: "stripe_timeout",
      p_permanent: false,
      p_claim_token: "tok-1",
      p_tenant_id: null,
    });
  });

  it("counts a row whose lease another worker took as fenced, not processed", async () => {
    handler.impl = async () => "tenant-1";
    const { db } = fakeDb([stripeRow()], "failed", false);
    const result = await processInboxBatch({}, db);
    expect(handler.calls).toBe(1);
    expect(result).toMatchObject({ claimed: 1, processed: 0, fenced: 1 });
  });

  it("dispatches a twilio row to the texts handler, never to billing", async () => {
    twilio.impl = async () => "tenant-2";
    const { db, of } = fakeDb([stripeRow({ provider: "twilio", event_type: "message.inbound" })]);
    const result = await processInboxBatch({}, db);
    expect(twilio.calls).toBe(1);
    expect(handler.calls).toBe(0);
    expect(of("inbox_complete")[0]?.args).toEqual({ p_id: 1, p_tenant_id: "tenant-2", p_claim_token: "tok-1" });
    expect(result).toMatchObject({ claimed: 1, processed: 1, dead: 0 });
  });

  it("dead-letters a twilio row whose handler says it can never apply", async () => {
    twilio.impl = async () => {
      throw new InboundPermanentError("unsupported_twilio_event");
    };
    const { db, of } = fakeDb([stripeRow({ provider: "twilio" })], "dead");
    await processInboxBatch({}, db);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "unsupported_twilio_event" });
  });
});

describe("processInboxBatch wiring and call step order", () => {
  it("wires the billing alert itself, so any route that drains the inbox raises alerts", async () => {
    await processInboxBatch({}, fakeDb([]).db);
    expect(wired.calls).toBe(1);
  });

  it("sets language and disposition (artifacts) before link_call_contact reads the disposition", async () => {
    const names: string[] = [];
    const fails: unknown[] = [];
    const agents = { id: "agent-1", tenant_id: "tenant-1", provider_project_id: "proj-1" };
    const chain: unknown = new Proxy(() => undefined, { get: (_t, p) => (p === "maybeSingle" ? async () => ({ data: agents, error: null }) : () => chain) });
    const db = {
      from: () => chain,
      rpc: async (name: string, args: Record<string, unknown>) => {
        names.push(name);
        if (name === "inbox_fail") fails.push(args.p_error);
        if (name === "inbox_claim") return { data: args.p_lane === "event" ? [stripeRow({ provider: "phonic", payload: endedPayload({ conversationId: "conv_synthetic-0001", agentId: "prov-agent", projectId: "proj-1" }) })] : [], error: null };
        if (name === "apply_call_snapshot") return { data: "call-1", error: null };
        if (name === "inbox_complete") return { data: true, error: null };
        return { data: null, error: null };
      },
    };
    await processInboxBatch({}, db as never);
    expect(fails).toEqual([]);
    expect(names.indexOf("link_conversation_artifacts_service")).toBeGreaterThan(names.indexOf("apply_call_snapshot"));
    expect(names.indexOf("link_conversation_artifacts_service")).toBeLessThan(names.indexOf("link_call_contact"));
  });
});

describe("processInboxBatch lease and settle failures", () => {
  it("starts no new row once the lease is nearly spent, and says how many it left", async () => {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      handler.impl = async () => {
        now += 40_000; // a slow Stripe call: 40 s of a 60 s lease
        return "tenant-1";
      };
      const rows = [stripeRow({ id: 1 }), stripeRow({ id: 2 }), stripeRow({ id: 3 })];
      const { db, of } = fakeDb(rows);
      const result = await processInboxBatch({ leaseSeconds: 60 }, db);
      expect(handler.calls).toBe(1);
      expect(of("inbox_complete")).toHaveLength(1);
      expect(result).toMatchObject({ claimed: 3, processed: 1, deferred: 2 });
    } finally {
      spy.mockRestore();
    }
  });

  it("runs the whole batch while the lease has time", async () => {
    handler.impl = async () => "tenant-1";
    const { db } = fakeDb([stripeRow({ id: 1 }), stripeRow({ id: 2 })]);
    const result = await processInboxBatch({ leaseSeconds: 60 }, db);
    expect(handler.calls).toBe(2);
    expect(result).toMatchObject({ processed: 2, deferred: 0 });
  });

  it("counts a failed inbox_fail as an error, logs only ids and a code, and still runs the next row", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      handler.impl = async () => {
        throw new Error("stripe_timeout");
      };
      const rows = [stripeRow({ id: 1 }), stripeRow({ id: 2 })];
      const { db } = fakeDb(rows);
      (db as unknown as { rpc: (n: string, a: unknown) => Promise<unknown> }).rpc = async (name: string) => {
        if (name === "inbox_claim") return { data: rows, error: null };
        if (name === "inbox_fail") return { data: null, error: { code: "23503", message: "synthetic detail" } };
        return { data: null, error: null };
      };
      const result = await processInboxBatch({ batch: 2 }, db);
      expect(handler.calls).toBe(2);
      expect(result).toMatchObject({ claimed: 2, errors: 2, fenced: 0, retried: 0, dead: 0 });
      expect(log).toHaveBeenCalledWith("inbox_fail_failed", 1, "23503");
      expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic detail");
    } finally {
      log.mockRestore();
    }
  });
});

describe("Q88: the after-call check for a refused recording", () => {
  const ended = (edit: (items: Record<string, unknown>[]) => void) => {
    const payload = endedPayload({ conversationId: "conv_q88synthetic", agentId: "agent-x", projectId: "proj-x" });
    edit(payload.data.conversation.items as unknown as Record<string, unknown>[]);
    return { id: 9, provider: "phonic", event_type: "conversation.ended", payload, claim_token: "t9" };
  };
  /** The agent lookup and apply_call_snapshot answering nothing (a deleted conversation) end the row early. */
  function phonicDb(row: Row, refuseFails = false) {
    const f = fakeDb([row]);
    const agent = { id: "a", tenant_id: "tn", provider_project_id: "proj-x" };
    const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: agent, error: null }) };
    const db = f.db as unknown as { rpc: (n: string, a: Record<string, unknown>) => Promise<unknown>; from?: () => unknown };
    const rpc = db.rpc;
    db.from = () => query;
    db.rpc = async (n, a) => {
      const answer = await rpc(n, a);
      return n === "recording_refuse_service" && refuseFails ? { data: null, error: { code: "XX000" } } : answer;
    };
    return { ...f, order: () => f.calls.map((c) => c.name).filter((n) => n === "recording_refuse_service" || n === "apply_call_snapshot") };
  }
  const said = (text: string) => ended((items) => void (items[1]!.post_call_transcript = text));
  const toolListed = (tool_calls: unknown) => ended((items) => void (items[0]!.tool_calls = tool_calls));

  it.each([
    ["the caller's words", said("please don't record me"), "words"],
    ["a listed decline tool call", toolListed([{ tool: { name: "decline_recording_0a1b2c3d4e5f" }, response_status_code: 500 }]), "tool"],
  ])("%s: the refusal is saved before the snapshot", async (_label, row, source) => {
    const f = phonicDb(row);
    await processInboxBatch({ batch: 1 }, f.db);
    expect(f.order()).toEqual(["recording_refuse_service", "apply_call_snapshot"]);
    expect(f.of("recording_refuse_service")[0]!.args).toEqual({ p_tenant_id: "tn", p_conversation_id: "conv_q88synthetic", p_source: source });
  });

  it("a replay saves again", async () => {
    const row = said("please don't record me");
    const f = phonicDb(row);
    await processInboxBatch({ batch: 1 }, f.db);
    await processInboxBatch({ batch: 1 }, f.db);
    expect(f.order().filter((n) => n === "recording_refuse_service")).toHaveLength(2);
  });

  it("a refusal that cannot be saved stores nothing and the row is retried", async () => {
    const f = phonicDb(said("please don't record me"), true);
    expect(await processInboxBatch({ batch: 1 }, f.db)).toMatchObject({ retried: 1, processed: 0 });
    expect(f.order()).toEqual(["recording_refuse_service"]);
  });

  it.each([
    ["an ordinary call", said("I don't mind being recorded")],
    ["the assistant's own words", ended((items) => void (items[0]!.post_call_transcript = "Please don't record me."))],
    ["an odd tool_calls value", toolListed("odd")],
    ["an odd entry in tool_calls", toolListed([null, 7, { tool: null }, { tool: { name: "lead_0a1b2c3d4e5f" } }])],
  ])("%s: stored as usual, no refusal", async (_label, row) => {
    const f = phonicDb(row);
    expect(await processInboxBatch({ batch: 1 }, f.db)).toMatchObject({ processed: 1 });
    expect(f.order()).toEqual(["apply_call_snapshot"]);
    });
  });

describe("processInboxBatch safety-word check (X6)", () => {
  /** A db that records every call; `from` serves the agent row, and the urgent check fails with `checkError`. */
  function phonicDb(row: Row, checkError: unknown = null) {
    const seen: string[] = [];
    const failed: Record<string, unknown>[] = [];
    const turns: unknown[] = [];
    const chain = (answer: unknown): unknown =>
      new Proxy(() => undefined, {
        get: (_t, p) => (p === "maybeSingle" ? async () => answer : p === "limit" ? async () => answer : () => chain(answer)),
      });
    const db = {
      from: () => chain({ data: { id: "agent-1", tenant_id: "tenant-1", provider_project_id: "proj-1" }, error: null }),
      rpc: async (name: string, args: Record<string, unknown>) => {
        seen.push(name);
        if (name === "inbox_claim") return { data: args.p_lane === "event" ? [row] : [], error: null };
        if (name === "apply_call_snapshot") {
          turns.push(...(args.p_turns as unknown[]));
          return { data: "call-1", error: null };
        }
        if (name === "inbox_fail") {
          failed.push(args);
          return { data: "failed", error: null };
        }
        if (name === "inbox_complete") return { data: true, error: null };
        return { data: null, error: name === "urgent_intent_check_service" ? checkError : null };
      },
    };
    return { db: db as never, seen, failed, turns };
  }

  const danger = "hi i think i smell gas in my basement";

  // tamper-ok: the lookup is gone (one RPC looks and writes), so its failure test and the write's are one.
  it("a failing urgent check retries the row, after the call and transcript are already saved", async () => {
    const payload = endedPayload({ conversationId: "conv_synthetic-0001", agentId: "prov-agent", projectId: "proj-1" });
    payload.data.conversation.items[1]!.live_transcript = danger;
    delete (payload.data.conversation.items[1] as { post_call_transcript?: string }).post_call_transcript;
    const { db, seen, failed, turns } = phonicDb(stripeRow({ provider: "phonic", payload }), { code: "57014" });
    const result = await processInboxBatch({}, db);
    expect(result).toMatchObject({ claimed: 1, processed: 0, retried: 1, dead: 0 });
    expect(failed).toEqual([expect.objectContaining({ p_error: "safety_intent_failed", p_permanent: false, p_tenant_id: "tenant-1" })]);
    expect(turns).toContainEqual(expect.objectContaining({ speaker: "caller", text: danger }));
    expect(seen.indexOf("apply_call_snapshot")).toBeLessThan(seen.indexOf("urgent_intent_check_service"));
    expect(seen).not.toContain("inbox_complete");
  });

  it.each([
    ["through the tool", false],
    ["in words", true],
  ])("a gas report on a call refused %s: the refusal is saved, and the safety check still reads the words", async (_label, inWords) => {
    const payload = endedPayload({ conversationId: "conv_synthetic-0004", agentId: "prov-agent", projectId: "proj-1" });
    const items = payload.data.conversation.items as unknown as Record<string, unknown>[];
    items[1]!.post_call_transcript = inWords ? `${danger}. please don't record me` : danger;
    if (!inWords) items[0]!.tool_calls = [{ tool: { name: "decline_recording_0a1b2c3d4e5f" } }];
    const { db, seen, failed } = phonicDb(stripeRow({ provider: "phonic", payload }));
    const reasons: unknown[] = [];
    const client = db as unknown as { rpc: (n: string, a: Record<string, unknown>) => Promise<unknown> };
    const rpc = client.rpc;
    client.rpc = (n, a) => (n === "urgent_intent_check_service" && reasons.push(a.p_reason), rpc(n, a));
    await processInboxBatch({}, db);
    expect(failed).toEqual([]);
    expect(seen.filter((n) => /^(recording_refuse_service|apply_call_snapshot|urgent_intent_check_service)$/.test(n))).toEqual(["recording_refuse_service", "apply_call_snapshot", "urgent_intent_check_service"]);
    expect(reasons).toEqual(["gas_smell"]);
  });

  it("a reconciled row runs the check once", async () => {
    const conversation = fakeConversation({ id: "conv_synthetic-0002", agentId: "prov-agent", projectId: "proj-1", startedAt: new Date(), endedAgoMs: 60_000, postCall: false });
    conversation.items[1]!.live_transcript = danger;
    const row = stripeRow({ provider: "phonic", event_type: "conversation.reconciled", dedupe_key: "reconcile.ended:conv_synthetic-0002", payload: buildReconciledPayload(conversation) });
    const { db, seen, failed } = phonicDb(row);
    await processInboxBatch({}, db);
    expect(failed).toEqual([]);
    expect(seen.filter((n) => n === "urgent_intent_check_service")).toHaveLength(1);
  });
});

describe("a conversation we read ourselves: first look and repair look", () => {
  const ID = "conv_synthetic-0002";

  /** One reconciled row through the handler. The refusal RPC marks the call, as the database does. */
  async function apply(look: "ended" | "repair", change: (c: ReturnType<typeof fakeConversation>) => void = () => undefined) {
    const conversation = fakeConversation({ id: ID, agentId: "prov-agent", projectId: "proj-1", startedAt: new Date(Date.now() - 3600_000), postCall: false });
    change(conversation);
    const row = { id: 1, provider: "phonic", event_type: "conversation.reconciled", dedupe_key: `reconcile.${look}:${ID}`, payload: buildReconciledPayload(conversation), claim_token: "tok-1" };
    const names: string[] = [];
    const args: Record<string, Record<string, unknown>> = {};
    const call = { recording_state: "pending", consent_state: "unknown" };
    const answer = (data: unknown) => {
      const chain: unknown = new Proxy(() => undefined, { get: (_t, p) => (p === "maybeSingle" ? async () => ({ data, error: null }) : () => chain) });
      return chain;
    };
    const db = {
      from: (table: string) => answer(table === "calls" ? call : { id: "agent-1", tenant_id: "tenant-1", provider_project_id: "proj-1" }),
      rpc: async (name: string, a: Record<string, unknown>) => {
        names.push(name);
        args[name] = a;
        if (name === "inbox_claim") return { data: a.p_lane === "reconcile" ? [row] : [], error: null };
        if (name === "recording_refuse_service") call.consent_state = "refused";
        if (name === "apply_call_snapshot") return { data: "call-1", error: null };
        if (name === "inbox_complete") return { data: true, error: null };
        return { data: null, error: null };
      },
    };
    await processInboxBatch({}, db as never);
    expect(names).toContain("inbox_complete");
    return { full: args.apply_call_snapshot?.p_full, turns: args.apply_call_snapshot?.p_turns as Array<{ text: string }>, copies: names.filter((n) => n === "inbox_enqueue_if_absent").length, args };
  }

  it("the first look is partial while a caller line has no post-call transcript", async () => {
    expect(await apply("ended")).toMatchObject({ full: false, copies: 0 });
  });

  it("the repair look is full, keeps the live words and queues the recording copy once", async () => {
    const r = await apply("repair");
    expect(r).toMatchObject({ full: true, copies: 1 });
    expect(r.turns.map((t) => t.text)).toEqual(["Thanks for calling.", "hi i need a callback"]);
    expect(r.args.inbox_enqueue_if_absent).toMatchObject({ p_dedupe_key: `recording.copy:${ID}` });
  });

  it("the repair look is full when the caller said nothing", async () => {
    expect(await apply("repair", (c) => void (c.items = [c.items[0]!]))).toMatchObject({ full: true, copies: 1 });
  });

  it("the repair look queues no copy when the caller refused the recording", async () => {
    expect(await apply("repair", (c) => void (c.items[1]!.live_transcript = "please don't record me"))).toMatchObject({ full: true, copies: 0 });
  });

  it("the repair look stays partial for a call that has not ended, and for one with no words", async () => {
    expect(await apply("repair", (c) => void (c.ended_at = null))).toMatchObject({ full: false, copies: 0 });
    expect(await apply("repair", (c) => void (c.items = []))).toMatchObject({ full: false, copies: 0 });
  });
});

describe("a line in a shape we do not read", () => {
  const NO = "Please don't record me.";
  const GAS = "I smell gas in my basement.";
  const ID = "conv_synthetic-0005";
  type Wire = ReturnType<typeof endedPayload>["data"]["conversation"];
  type Edit = (conversation: Wire, caller: Record<string, unknown>) => void;

  /** One ended call through the handler, as the webhook sends it or as we read it ourselves. */
  async function run(change: Edit, route: "webhook" | "read" = "webhook") {
    const wire = endedPayload({ conversationId: ID, agentId: "prov-agent", projectId: "proj-1" });
    change(wire.data.conversation, wire.data.conversation.items[1] as unknown as Record<string, unknown>);
    let row: Record<string, unknown> = { event_type: "conversation.ended", dedupe_key: `conversation.ended:${ID}`, payload: wire };
    if (route === "read") {
      const body = JSON.stringify({ conversation: { ...wire.data.conversation, call_info: wire.data.call_info } });
      const client = createPhonicClient({ apiKey: "synthetic", fetch: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch });
      const got = await client.getConversation(ID);
      if (!got.ok) throw new Error(got.reason);
      row = { event_type: "conversation.reconciled", dedupe_key: `reconcile.ended:${ID}`, payload: JSON.parse(JSON.stringify(buildReconciledPayload(got.data))) };
    }
    const seen: Array<{ name: string; args: Record<string, unknown> }> = [];
    const call = { recording_state: "pending", consent_state: "unknown" };
    const answer = (data: unknown) => {
      const chain: unknown = new Proxy(() => undefined, { get: (_t, p) => (p === "maybeSingle" ? async () => ({ data, error: null }) : () => chain) });
      return chain;
    };
    const db = {
      from: (table: string) => answer(table === "calls" ? call : { id: "agent-1", tenant_id: "tenant-1", provider_project_id: "proj-1" }),
      rpc: async (name: string, args: Record<string, unknown>) => {
        seen.push({ name, args });
        if (name === "inbox_claim") return { data: args.p_lane === (route === "read" ? "reconcile" : "event") ? [{ id: 1, provider: "phonic", claim_token: "tok-1", ...row }] : [], error: null };
        if (name === "recording_refuse_service") call.consent_state = "refused";
        if (name === "apply_call_snapshot") return { data: "call-1", error: null };
        if (name === "inbox_complete") return { data: true, error: null };
        return { data: null, error: null };
      },
    };
    await processInboxBatch({}, db as never);
    const of = (name: string) => seen.filter((c) => c.name === name).map((c) => c.args);
    const stored = of("apply_call_snapshot")[0];
    return {
      done: of("inbox_complete").length,
      refusal: of("recording_refuse_service").map((a) => a.p_source),
      copies: of("inbox_enqueue_if_absent").length,
      urgent: of("urgent_intent_check_service").map((a) => a.p_reason),
      alerts: of("billing_alert_record"),
      turns: (stored?.p_turns ?? []) as Array<{ seq: number; text: string }>,
      seconds: (stored?.p_call as { duration_seconds: number | null } | undefined)?.duration_seconds,
    };
  }

  const other = (words: string): Edit => (_c, caller) => void Object.assign(caller, { role: "caller", post_call_transcript: words });

  it.each(["webhook", "read"] as const)("a no to recording in it counts and its words are not stored (%s)", async (route) => {
    const r = await run(other(NO), route);
    expect(r).toMatchObject({ done: 1, refusal: ["words"], copies: 0 });
    expect(JSON.stringify(r.turns)).not.toContain(NO);
    expect(r.alerts).toHaveLength(1);
  });

  it.each(["webhook", "read"] as const)("an empty version does not hide a later one with words (%s)", async (route) => {
    const r = await run((_c, caller) => void Object.assign(caller, { role: "caller", redacted_transcript: "", post_call_transcript: " ", live_transcript: NO }), route);
    expect(r).toMatchObject({ refusal: ["words"], copies: 0 });
  });

  it("a danger word in it raises urgent and its words are not stored", async () => {
    const r = await run(other(GAS));
    expect(r).toMatchObject({ done: 1, urgent: ["gas_smell"] });
    expect(JSON.stringify(r.turns)).not.toContain(GAS);
  });

  it.each([
    ["item_idx -1", { item_idx: -1 }],
    ["a numeric started_at", { started_at: 12345 }],
  ])("a caller line with %s keeps its words", async (_label, odd) => {
    const r = await run((_c, caller) => void Object.assign(caller, odd));
    expect(r.turns).toContainEqual(expect.objectContaining({ seq: 1, speaker: "caller", text: "Hi, my roof is leaking." }));
    expect(r.alerts).toEqual([]);
  });

  it("two such calls on one day use one alert key, with no business and no words", async () => {
    const alerts = [...(await run(other(NO))).alerts, ...(await run(other(GAS))).alerts];
    const key = `phonic_lines_unread:${new Date().toISOString().slice(0, 10)}`;
    expect(alerts).toEqual([1, 2].map(() => ({ p_kind: "billing_attention", p_tenant_id: null, p_dedupe_key: key, p_result: "not_connected" })));
  });

  it("a call with only good lines raises no alert", async () => {
    expect(await run(() => undefined)).toMatchObject({ done: 1, alerts: [], copies: 1 });
  });

  it.each(["webhook", "read"] as const)("a call length of -5 keeps the call (%s)", async (route) => {
    expect(await run((c) => void (c.duration_ms = -5), route)).toMatchObject({ done: 1, seconds: null });
  });
});

describe("processInboxBatch unconfirmed booking check (Q185)", () => {
  interface Stored {
    consent?: string;
    visits?: Array<{ id: string; status: string }>;
    confirmedAudit?: Array<{ resource_id: string }>;
    reason?: string;
    writeError?: unknown;
    attempts?: number;
    /** Our own read of an ended call whose post-call pass is not done: not a full reading. */
    partial?: boolean;
  }

  /** `reason` is the stored call-back request; a write through the RPC changes it, as the database does. */
  async function run(change: (items: Record<string, unknown>[]) => void, stored: Stored = {}, times = 1) {
    const payload = endedPayload({ conversationId: "conv_synthetic-0005", agentId: "prov-agent", projectId: "proj-1" });
    const items = payload.data.conversation.items as unknown as Record<string, unknown>[];
    items[0]!.post_call_transcript = "You're booked for Tuesday.";
    change(items);
    let row = { ...stripeRow({ provider: "phonic", payload }), attempts: stored.attempts ?? 1, max_attempts: 8 };
    if (stored.partial) {
      const conversation = fakeConversation({ id: "conv_synthetic-0005", agentId: "prov-agent", projectId: "proj-1", startedAt: new Date(Date.now() - 3600_000), postCall: false });
      conversation.items[0]!.live_transcript = "You're booked for Tuesday.";
      row = { ...row, event_type: "conversation.reconciled", dedupe_key: "reconcile.ended:conv_synthetic-0005", payload: buildReconciledPayload(conversation) as never };
    }
    let reason = stored.reason;
    const seen: string[] = [];
    const writes: unknown[] = [];
    const failed: Record<string, unknown>[] = [];
    const answer = (table: string) => {
      const data = () =>
        table === "calls" ? { consent_state: stored.consent ?? "unknown", recording_state: "pending" }
        : table === "appointments" ? (stored.visits ?? [])
        : table === "audit_log" ? (stored.confirmedAudit ?? [])
        : table === "conversation_intents" ? (reason === undefined ? null : { reason })
        : { id: "agent-1", tenant_id: "tenant-1", provider_project_id: "proj-1" };
      const chain: unknown = new Proxy(() => undefined, {
        get: (_t, p) =>
          p === "then" ? (done: (v: unknown) => void) => done({ data: data(), error: null })
          : p === "maybeSingle" ? async () => ({ data: data(), error: null })
          : () => chain,
      });
      return chain;
    };
    const db = {
      from: answer,
      rpc: async (name: string, a: Record<string, unknown>) => {
        seen.push(name);
        if (name === "inbox_claim") return { data: a.p_lane === "event" ? [row] : [], error: null };
        if (name === "apply_call_snapshot") return { data: "call-1", error: null };
        if (name === "inbox_fail") return (failed.push(a), { data: "failed", error: null });
        if (name === "inbox_complete") return { data: true, error: null };
        if (name === "callback_request_service") {
          writes.push(a);
          if (!stored.writeError) reason = a.p_reason as string;
          return { data: true, error: stored.writeError ?? null };
        }
        return { data: null, error: null };
      },
    };
    for (let i = 0; i < times; i++) await processInboxBatch({ batch: 1 }, db as never);
    return { seen, writes: writes as Array<{ p_reason: string }>, failed };
  }
  const same = () => undefined;

  it("flags the call once, before the call row is linked", async () => {
    const r = await run(same, {}, 2);
    expect(r.failed).toEqual([]);
    expect(r.writes).toEqual([{ p_tenant_id: "tenant-1", p_conversation_id: "conv_synthetic-0005", p_reason: UNCONFIRMED_BOOKING, p_best_time: null, p_callback_e164: null }]);
    expect(r.seen.indexOf("callback_request_service")).toBeLessThan(r.seen.indexOf("link_conversation_artifacts_service"));
  });

  it("keeps the caller's own reason after ours", async () => {
    expect((await run(same, { reason: "Roof leak" })).writes[0]!.p_reason).toBe(`${UNCONFIRMED_BOOKING} · Roof leak`);
  });

  it.each([["letters", "x"], ["emoji", "\u{1F525}"]])("cuts a full length reason of %s to the 300 characters the database takes", async (_label, char) => {
    const [write] = (await run(same, { reason: char.repeat(300) })).writes;
    expect(Array.from(write!.p_reason)).toHaveLength(300); // char_length counts code points, as Array.from does
    expect(write!.p_reason.startsWith(`${UNCONFIRMED_BOOKING} · ${char}`)).toBe(true);
    expect(write!.p_reason.isWellFormed()).toBe(true);
  });

  it("flags an ended call on a partial reading", async () => {
    const r = await run(same, { partial: true }, 2);
    expect(r.failed).toEqual([]);
    expect(r.writes).toHaveLength(1);
  });

  it("on the last try a failed flag is logged without words and the call is still linked and copied", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await run(same, { writeError: { code: "57014" }, attempts: 8 });
    expect(r.failed).toEqual([]);
    expect(r.seen).toEqual(expect.arrayContaining(["link_conversation_artifacts_service", "link_call_contact", "inbox_enqueue_if_absent", "inbox_complete"]));
    expect(log.mock.calls).toEqual([["booking_claim_flag_failed", 1]]);
    log.mockRestore();
  });

  it.each(["held", "pending_external", "cancelled"])("a visit never confirmed (%s) is flagged", async (status) => {
    expect((await run(same, { visits: [{ id: "v1", status }] })).writes).toHaveLength(1);
  });

  it.each([
    ["a confirmed visit", { visits: [{ id: "v1", status: "confirmed" }] }],
    ["a visit confirmed and later cancelled", { visits: [{ id: "v1", status: "cancelled" }], confirmedAudit: [{ resource_id: "v1" }] }],
    ["a call stored as refused", { consent: "refused" }],
  ])("%s: nothing is written", async (_label, stored) => {
    expect((await run(same, stored)).writes).toEqual([]);
  });

  it.each([
    ["the caller's words", (items: Record<string, unknown>[]) => void ((items[0]!.post_call_transcript = "Thanks for calling."), (items[1]!.post_call_transcript = "You're booked for Tuesday."))],
    ["a refused call", (items: Record<string, unknown>[]) => void (items[1]!.post_call_transcript = "please don't record me")],
  ])("%s: nothing is written", async (_label, change) => {
    const r = await run(change);
    expect(r.failed).toEqual([]);
    expect(r.writes).toEqual([]);
  });

  it("a failed write retries the row with no words in the error", async () => {
    const r = await run(same, { writeError: { code: "57014" } });
    expect(r.failed).toEqual([expect.objectContaining({ p_error: "booking_claim_flag_failed", p_permanent: false })]);
  });
});
