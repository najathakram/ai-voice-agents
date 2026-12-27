import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { PhonicWriter } from "@/integrations/phonic/client";
import { createRecordingNotifier } from "@/modules/billing/notifier";
import { runPlatformAlertEmails } from "@/modules/billing/platform-alerts";
import { currentFixedLinesSha256 } from "@/modules/receptionist/compile";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { HOLDING_GREETING, HOLDING_PROMPT } from "@/modules/receptionist/holding-lines";
import { compileForAgent, publishRelease } from "@/modules/receptionist/releases";
import { providerToolName } from "@/modules/receptionist/tool-names";
import { KnowledgeContentSchema, SERVICE_RPC } from "@/modules/receptionist/types";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { FakeSms, makeCallerJob, makeOwnerJob, NOON } from "../support/fake-sms";

// Q104: a suspended or lapsed business gets the holding line only (owner ruling 2026-12-21). Every path is driven with the
// business out of service, then another business (or the same one in service) to prove nothing else changed. Synthetic only.

const NOW = new Date("2026-12-21T12:00:00Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const OUT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const DANGER = "If anyone is in danger, get to a safe place and call 911.";
/** The fixed lines hash before the recording notice (Q88): releases already published carry it. */
const BEFORE_Q88 = "fd60d82301f4621eb0cf3b54b997f2d6e3b603d75a55e00abc6306c2554632a4";
const GREETING = `Thanks for calling. ${DANGER} We cannot take your call right now. Please try again later. Goodbye.`;

type Row = Record<string, unknown>;

/** supabase-js over in-memory rows, plus the one new database function and the inbox enqueue. */
function world(tables: Record<string, Row[]> = {}) {
  const db = {
    tables,
    broken: new Set<string>(),
    rpcs: [] as { name: string; args: Record<string, unknown> }[],
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const answer = (data: unknown) => (db.broken.has(table) ? { data: null, count: null, error: { message: "down" } } : { data, count: rows.length, error: null });
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), q),
        in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), q),
        order: () => q,
        limit: () => q,
        not: (c: string, _op: string, v: unknown) => ((rows = rows.filter((r) => (r[c] ?? null) !== v)), q),
        maybeSingle: async () => answer(rows[0] ?? null),
        then: (ok: (v: unknown) => void) => ok(answer(rows)),
        /** Q124: the queue row asking Phonic to delete a counted call. */
        upsert: async (row: Row) => {
          (tables[table] ??= []).push(row);
          return { error: null };
        },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      db.rpcs.push({ name, args });
      if (name === "service_held_call_record_service") {
        const held = (tables.service_held_calls ??= []);
        if (!held.some((r) => r.provider_conversation_id === args.p_conversation_id)) held.push({ tenant_id: args.p_tenant_id, provider_conversation_id: args.p_conversation_id });
        return { data: true, error: null };
      }
      if (name === "agent_service_hold_service") {
        const agent = tables.agents!.find((r) => r.id === args.p_agent_id)!;
        agent.service_hold_since = args.p_held ? (agent.service_hold_since ?? NOW.toISOString()) : null;
        return { data: agent.service_hold_since, error: null };
      }
      if (name === SERVICE_RPC.jobLeaseAcquire) return { data: "token", error: null };
      if (name === SERVICE_RPC.agentReleaseMarkPublished) return { data: 2, error: null };
      return { data: name === "inbox_enqueue" ? "inserted" : null, error: null };
    },
  };
  return db;
}
type World = ReturnType<typeof world>;
const asClient = (w: World) => w as unknown as SupabaseClient;

const sub = (tenant: string, status: string, over: Row = {}): Row => ({
  tenant_id: tenant, status, pause_collection: false, cancel_at_period_end: false, past_due_since: null, created_at: at(-60), ...over,
});
const business = (status: string, subs: Row[] = []): World =>
  world({
    tenants: [{ id: OUT, status }, { id: OTHER, status: "active" }],
    billing_subscriptions: [...subs, sub(OTHER, "active")],
    agents: [
      { tenant_id: OUT, provider: "phonic", provider_agent_id: "agent_out" },
      { tenant_id: OTHER, provider: "phonic", provider_agent_id: "agent_other" },
    ],
    phone_numbers: [{ tenant_id: OUT, forwarding_did: "+15550100002" }],
  });
const lapsed = () => business("active", [sub(OUT, "canceled")]);

let db: World = business("active");
let auth = { tenantId: OUT, agentId: "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f" };
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => db }));
vi.mock("@/server/tool-auth", () => ({ authenticateTool: async () => auth }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({ PHONIC_WEBHOOK_SECRET: SECRET }) }));
vi.mock("@/modules/billing/plan", () => ({ getActivePlan: async () => ({ graceDays: 7 }) }));
/** What the billing job's wiring (service-hold-server.ts) is handed; only the restore tests set it. */
let restoreWorld: ReturnType<typeof published> | null = null;
vi.mock("@/modules/receptionist/publish-server", () => ({ publishDeps: async () => restoreWorld!.deps }));
vi.mock("@/integrations/phonic/client", async (original) => ({ ...(await original<object>()), createPhonicClient: () => restoreWorld!.deps.phonic }));

const { readServiceState, isInService } = await import("@/modules/billing/service-state");
const { toolRoute } = await import("@/server/tool-handler");
const { ingestPhonicWebhook } = await import("@/modules/calls/ingest");
const { sendText } = await import("@/modules/texts/send");
const { createServiceHoldStore, runServiceHold } = await import("@/modules/receptionist/service-hold");
const { supabaseReconcileStore } = await import("@/modules/calls/reconcile");
const { serviceHoldStep } = await import("@/modules/receptionist/service-hold-server");
const { POST: emergency } = await import("@/app/api/tools/emergency/route");

beforeEach(() => {
  auth = { ...auth, tenantId: OUT };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const STATES: [string, World, string][] = [
  ["active", business("active", [sub(OUT, "active")]), "in_service"],
  ["trialing", business("active", [sub(OUT, "trialing")]), "in_service"],
  ["in grace", business("active", [sub(OUT, "past_due", { past_due_since: at(-2) })]), "in_service"],
  ["canceled but paid to the end of the period", business("active", [sub(OUT, "active", { cancel_at_period_end: true })]), "in_service"],
  ["onboarding, made by hand, not paid yet (customer 1)", business("onboarding"), "in_service"],
  ["never subscribed", business("active"), "in_service"],
  ["paid again after an old cancel", business("active", [sub(OUT, "canceled", { created_at: at(-90) }), sub(OUT, "active")]), "in_service"],
  ["canceled, then a checkout never finished (incomplete)", business("active", [sub(OUT, "canceled", { created_at: at(-90) }), sub(OUT, "incomplete")]), "lapsed"],
  ["canceled, then an expired checkout", business("active", [sub(OUT, "canceled", { created_at: at(-90) }), sub(OUT, "incomplete_expired")]), "lapsed"],
  ["only an unfinished checkout", business("onboarding", [sub(OUT, "incomplete")]), "in_service"],
  ["active, with a newer unfinished checkout", business("active", [sub(OUT, "active", { created_at: at(-90) }), sub(OUT, "incomplete")]), "in_service"],
  ["past grace", business("active", [sub(OUT, "past_due", { past_due_since: at(-8) })]), "lapsed"],
  ["unpaid", business("active", [sub(OUT, "unpaid")]), "lapsed"],
  ["canceled and over", lapsed(), "lapsed"],
  ["suspended", business("suspended", [sub(OUT, "active")]), "suspended"],
];

describe("one in service decision", () => {
  it.each(STATES)("%s", async (_name, w, state) => {
    expect(await readServiceState(asClient(w), OUT, NOW)).toBe(state);
    expect(await isInService(asClient(w), OUT, NOW)).toBe(state === "in_service");
  });

  it("a billing read error never cuts a business off: unknown, logged, treated as in service", async () => {
    const w = lapsed();
    w.broken.add("billing_subscriptions");
    expect(await readServiceState(asClient(w), OUT, NOW)).toBe("unknown");
    expect(await isInService(asClient(w), OUT, NOW)).toBe(true);
    expect(console.error).toHaveBeenCalledWith("service_state_read_failed");
  });
});

describe("the holding line words", () => {
  it("the greeting is the ruled text", () => {
    expect(HOLDING_GREETING).toBe("Thanks for calling. If anyone is in danger, get to a safe place and call 911. We cannot take your call right now. Please try again later. Goodbye.");
  });

  it("the prompt carries both fixed safety lines word for word, promises no callback and leaves the fixed lines alone", () => {
    expect(HOLDING_PROMPT).toContain(`say only this: ${FIXED_LINES.safety_gas.en} `);
    expect(HOLDING_PROMPT).toContain(`say only this: ${FIXED_LINES.safety_co.en} `);
    expect(HOLDING_PROMPT).toContain(`For any other emergency, say only this: ${DANGER} `);
    expect(HOLDING_PROMPT).toContain(`say once: ${DANGER} We cannot take your call right now. Please try again later. Goodbye. `);
    expect(HOLDING_PROMPT).not.toContain("I will ask someone");
    // The holding line takes nothing from the caller, so it plays no recording notice.
    expect(`${HOLDING_GREETING} ${HOLDING_PROMPT}`).not.toContain(FIXED_LINES.recording_notice.en);
    expect(HOLDING_PROMPT).not.toContain("decline_recording");
    expect(currentFixedLinesSha256()).toBe("f80c46d713c3657f83f03a3d6ff09c6d551c2d5f740e491530d48cd5ae3b749e");
  });
});

describe("tool routes", () => {
  const request = () =>
    new Request("http://localhost/api/tools/x", { method: "POST", body: JSON.stringify({ lang: "en", call_info: { conversation_id: "conv-1" } }) });
  const run = vi.fn(async () => ({ status: "ok" as const, say: "RAN" }));
  const answer = async (safety: boolean) =>
    (await (await toolRoute({ tool: safety ? "emergency" : "lead", schema: z.object({}), run, ...(safety ? { safetyAnswer: () => "SAFE" } : {}) })(request())).json()) as { status: string; say: string };

  it.each([
    ["gas", FIXED_LINES.safety_gas.en],
    ["carbon_monoxide", FIXED_LINES.safety_co.en],
    ["other", DANGER],
    [undefined, DANGER],
    ["no body", DANGER],
  ])("out of service: the emergency tool, kind %s, says its safety line and writes nothing", async (kind, said) => {
    db = lapsed();
    const body = kind === "no body" ? "not json" : JSON.stringify({ kind, lang: "en", call_info: { conversation_id: "conv-1" } });
    const res = await emergency(new Request("http://localhost/api/tools/emergency", { method: "POST", body }));
    expect(await res.json()).toEqual({ status: "ok", say: said, data: null });
    expect(db.rpcs).toEqual([]);
  });

  it.each([false, true])("out of service: the holding line, nothing run and nothing written (safety tool: %s)", async (safety) => {
    db = lapsed();
    run.mockClear();
    expect(await answer(safety)).toMatchObject({ say: safety ? DANGER : GREETING });
    expect(run).not.toHaveBeenCalled();
    expect(db.rpcs).toEqual([]);
  });

  it("another business, and a business whose billing cannot be read, are served as before", async () => {
    db = lapsed();
    auth = { ...auth, tenantId: OTHER };
    expect(await answer(false)).toMatchObject({ say: "RAN" });
    auth = { ...auth, tenantId: OUT };
    db.broken.add("billing_subscriptions");
    expect(await answer(false)).toMatchObject({ say: "RAN" });
  });
});

describe("call ingest", () => {
  const deliver = async (payload: unknown) => {
    const body = JSON.stringify(payload);
    return ingestPhonicWebhook(body, signedHeaders(body, SECRET));
  };
  /** A call the holding line answered. */
  const ended = (conv: string, agentId: string) => endedPayload({ conversationId: conv, agentId, projectId: "proj_1", greeting: HOLDING_GREETING });
  const stored = () => db.rpcs.filter((r) => r.name === "inbox_enqueue");

  it("out of service: only a count, once per call however often it is delivered; the payload never reaches the inbox", async () => {
    db = lapsed();
    const conv = conversationId();
    for (let i = 0; i < 2; i += 1) expect((await deliver(ended(conv, "agent_out"))).status).toBe(200);
    expect(stored()).toEqual([]);
    expect(db.tables.service_held_calls).toEqual([{ tenant_id: OUT, provider_conversation_id: conv }]);
    expect(JSON.stringify(db.rpcs)).not.toContain("+15550100001");
  });

  it("an ended event that names no agent is matched by the dialled number", async () => {
    db = lapsed();
    const conv = conversationId();
    const payload = ended(conv, "x");
    await deliver({ ...payload, data: { ...payload.data, conversation: { ...payload.data.conversation, agent: null } } });
    expect(stored()).toEqual([]);
    expect(db.tables.service_held_calls).toHaveLength(1);
  });

  it("another business's call is stored as before", async () => {
    db = lapsed();
    await deliver(ended(conversationId(), "agent_other"));
    expect(stored()).toHaveLength(1);
    expect(db.tables.service_held_calls ?? []).toEqual([]);
  });
});

describe("texts", () => {
  it.each([makeCallerJob(), makeOwnerJob()])("out of service: nothing is sent ($kind)", async (job) => {
    const sms = new FakeSms();
    const finishes: unknown[] = [];
    const deps = { sms, finish: async (_j: unknown, f: unknown) => void finishes.push(f), now: () => NOON, appBaseUrl: "https://app.example.test", inService: async (id: string) => id !== job.tenantId };
    expect(await sendText(job, deps)).toEqual({ kind: "skipped", reason: "not_allowed" });
    expect(sms.calls).toHaveLength(0);
    expect(finishes).toEqual([{ outcome: "skipped", code: "not_allowed" }]);
  });
});

describe("customer 1: made by hand, hears the receptionist before paying", () => {
  it("tools run, the call is stored and the hold step never picks the business up", async () => {
    db = business("onboarding");
    const body = JSON.stringify(endedPayload({ conversationId: conversationId(), agentId: "agent_out", projectId: "proj_1" }));
    expect((await ingestPhonicWebhook(body, signedHeaders(body, SECRET))).status).toBe(200);
    expect(db.rpcs.map((r) => r.name)).toEqual(["inbox_enqueue"]);
    expect(await createServiceHoldStore(asClient(db), NOW).outOfServiceTenants()).toEqual([]);
    expect(await createServiceHoldStore(asClient(lapsed()), NOW).outOfServiceTenants()).toEqual([OUT]);
  });
});

describe("reconciliation", () => {
  it("a missed call of an out of service business is counted and treated as nothing to store", async () => {
    db = lapsed();
    expect(await supabaseReconcileStore(asClient(db)).hasFullCall("conv-missed", "agent_out", HOLDING_GREETING)).toBe(true);
    expect(await supabaseReconcileStore(asClient(db)).hasFullCall("conv-other", "agent_other", HOLDING_GREETING)).toBe(false);
    expect(db.tables.service_held_calls).toEqual([{ tenant_id: OUT, provider_conversation_id: "conv-missed" }]);
  });
});

/** A live Phonic agent as the hold step sees it. */
function phonicAgent(over: Partial<{ welcome_message: string; system_prompt: string; tools: string[] }> = {}) {
  const agent = { welcome_message: "Thanks for calling Acme.", system_prompt: "PUBLISHED", tools: ["lead"], ...over };
  const writes: Record<string, unknown>[] = [];
  const state = { failWrites: false, ignoreWrites: false, onWrite: () => undefined as void };
  const phonic = {
    async getAgent() {
      return { ok: true, data: { ...agent, id: "p", projectId: "x", project: "main", generateWelcomeMessage: false } };
    },
    async updateAgent(_id: string, body: Record<string, unknown>) {
      if (state.failWrites) return { ok: false, reason: "unavailable" };
      writes.push(body);
      state.onWrite();
      if (!state.ignoreWrites) Object.assign(agent, body);
      return { ok: true, data: null };
    },
  } as unknown as PhonicWriter;
  return { agent, writes, state, phonic };
}

function hold(options: { published?: string | null; agents?: number } = {}) {
  const live = phonicAgent();
  const tenants: Record<string, "lapsed" | "in_service" | "unknown"> = { [OUT]: "lapsed", [OTHER]: "in_service" };
  const marks = new Map<string, string>();
  const agents = Array.from({ length: options.agents ?? 1 }, (_, i) => ({ tenantId: OUT, agentId: `agent-${i + 1}`, providerAgentId: "p" }));
  /** What publishedReleaseId answers, call by call; the last answer stays. */
  const releases: (string | null)[] = [options.published === undefined ? "rel-1" : options.published];
  const clock = { now: NOW };
  const lease = { taken: false, broken: false, calls: [] as string[] };
  const notifier = createRecordingNotifier();
  const sent: string[] = [];
  const republishResult = { ok: true, reason: "push_failed", onSend: () => undefined as void };
  const run = () =>
    runServiceHold({
      store: {
        outOfServiceTenants: async () => Object.keys(tenants).filter((t) => tenants[t] !== "in_service"),
        activeAgents: async (ids) => (ids.includes(OUT) ? agents : []),
        heldAgents: async () => agents.filter((a) => marks.has(a.agentId)),
        state: async (t) => tenants[t]!,
        mark: async (_t, id, on) => (on ? (marks.get(id) ?? marks.set(id, NOW.toISOString()).get(id)!) : (marks.delete(id), null)),
        publishedReleaseId: async () => (releases.length > 1 ? releases.shift()! : releases[0]!),
      },
      phonic: live.phonic,
      lease: {
        rpc: async (name, args) => {
          lease.calls.push(`${name}:${String(args.p_name)}`);
          if (lease.broken) return { data: null, error: { message: "down" } };
          return { data: name === SERVICE_RPC.jobLeaseAcquire && lease.taken ? null : "token", error: null };
        },
      },
      republish: async (t, r) => {
        republishResult.onSend();
        if (!republishResult.ok) return { ok: false, reason: republishResult.reason };
        sent.push(`${t}:${r}`);
        Object.assign(live.agent, { welcome_message: "Thanks for calling Acme.", system_prompt: "PUBLISHED", tools: ["lead"] });
        return { ok: true, value: null };
      },
      notifier,
      now: () => clock.now,
    });
  return { run, live, tenants, marks, notifier, sent, republishResult, releases, clock, lease };
}
const kinds = (w: ReturnType<typeof hold>) => w.notifier.sent.map((n) => n.kind);

describe("switching the live agent", () => {
  it("switches to the holding line with no tools, and a replay writes nothing", async () => {
    const w = hold();
    expect(await w.run()).toMatchObject({ switched: 1, failed: 0 });
    // Exactly these keys: no pause or interrupt setting, which a publish would not take back.
    expect(w.live.writes).toEqual([{ generate_welcome_message: false, welcome_message: GREETING, system_prompt: HOLDING_PROMPT, tools: [] }]);
    expect(await w.run()).toMatchObject({ switched: 0, failed: 0 });
    expect(w.live.writes).toHaveLength(1);
    expect(new Set(w.notifier.sent.map((n) => n.dedupeKey))).toEqual(new Set([`service_held:${OUT}:${NOW.toISOString()}`]));
  });

  it("a failed switch alerts staff, keeps the mark and succeeds on the next run", async () => {
    const w = hold();
    w.live.state.failWrites = true;
    expect(await w.run()).toMatchObject({ switched: 0, failed: 1 });
    expect(kinds(w)).toEqual(["service_held", "service_switch_failed"]);
    expect(w.marks.size).toBe(1);
    w.live.state.failWrites = false;
    expect(await w.run()).toMatchObject({ switched: 1, failed: 0 });
  });

  it("after re-subscribing the published release is sent again; a failed restore alerts and is retried", async () => {
    const w = hold();
    await w.run();
    w.tenants[OUT] = "in_service";
    w.republishResult.ok = false;
    expect(await w.run()).toMatchObject({ restored: 0, failed: 1 });
    expect(w.notifier.sent.at(-1)!.dedupeKey).toContain("service_switch_failed:restore:");
    expect(w.marks.size).toBe(1);
    w.republishResult.ok = true;
    expect(await w.run()).toMatchObject({ restored: 1, failed: 0 });
    expect(w.sent).toEqual([`${OUT}:rel-1`]);
    expect(w.marks.size).toBe(0);
  });

  it("an agent never published keeps the same holding line on restore", async () => {
    const w = hold({ published: null });
    await w.run();
    w.tenants[OUT] = "in_service";
    expect(await w.run()).toMatchObject({ restored: 1 });
    expect(w.live.agent).toMatchObject({ welcome_message: GREETING, system_prompt: HOLDING_PROMPT, tools: [] });
    expect(w.live.writes).toHaveLength(1);
    expect(w.sent).toEqual([]);
  });

  it("a state that cannot be read changes nothing, neither way", async () => {
    const w = hold();
    w.tenants[OUT] = "unknown";
    expect(await w.run()).toMatchObject({ switched: 0, unknown: 1 });
    expect(w.live.writes).toEqual([]);
    w.tenants[OUT] = "lapsed";
    await w.run();
    w.tenants[OUT] = "unknown";
    expect(await w.run()).toMatchObject({ restored: 0, unknown: 2 });
    expect(w.sent).toEqual([]);
  });
});

const DECLINE = () => providerToolName("decline_recording", auth.agentId);

/** A held business that paid again: its published release, made before the fixed lines last changed, and Phonic as it is now. */
function published(options: { missingTool?: boolean; beforeNotice?: boolean } = {}) {
  const compiled = compileForAgent(
    {
      tenant: { name: "Example Plumbing", timezone: "America/Chicago" },
      knowledge: KnowledgeContentSchema.parse({
        companyName: "Example Plumbing", greeting: "Thanks for calling Example Plumbing.", recordingNotice: null, about: "", services: [],
        serviceArea: { summary: "", zips: [] }, faqs: [{ id: "free", question: "Free estimates?", answer: "Yes." }], policies: [],
        emergency: { script: "", escalateTo: "callback" }, neverSay: [],
      }),
      publishedAt: "2026-12-05T12:00:00Z", translations: [], tools: { baseUrl: "https://app.example.test" }, spanishEvalPassed: false,
    },
    auth.agentId,
  );
  const config = { agent: compiled.agent, tools: compiled.tools } as unknown as { agent: Record<string, unknown>; tools: ({ name: string } & Record<string, unknown>)[] };
  if (options.beforeNotice) {
    // As published before Q88: no notice in the greeting, no decline tool.
    config.tools = config.tools.filter((t) => t.name !== DECLINE());
    config.agent.tools = (config.agent.tools as string[]).filter((n) => n !== DECLINE());
    config.agent.welcome_message = "Thanks for calling Example Plumbing.";
  }
  const agent: Record<string, unknown> = { welcome_message: HOLDING_GREETING, system_prompt: HOLDING_PROMPT, tools: [] };
  const phonic = {
    getAgent: async () => ({ ok: true, data: { ...agent, id: "p", projectId: "x", project: "main", generateWelcomeMessage: false } }),
    updateAgent: async (_id: string, body: Record<string, unknown>) => (Object.assign(agent, body), { ok: true, data: null }),
    getTool: async (name: string) =>
      options.missingTool ? { ok: false, reason: "not_found" } : { ok: true, data: { id: name, fields: config.tools.find((t) => t.name === name)! } },
    updateTool: async () => ({ ok: true, data: null }),
  } as unknown as PhonicWriter;
  const database = business("active", [sub(OUT, "active")]);
  database.tables.agents = [{ id: auth.agentId, tenant_id: OUT, provider: "phonic", provider_agent_id: "p", status: "active", service_hold_since: at(-3) }];
  database.tables.agent_releases = [{ id: "rel-1", tenant_id: OUT, agent_id: auth.agentId, status: "published" }];
  const release = {
    id: "rel-1", tenantId: OUT, agentId: auth.agentId, status: "published", config, fixedLinesSha256: options.beforeNotice ? BEFORE_Q88 : "0".repeat(64), providerAgentId: "p",
  };
  const deps = {
    service: asClient(database) as never, phonic, load: async () => release, toolsBaseUrl: "https://app.example.test",
    transferDestination: async () => null, hasToolCredential: async () => true, inService: async () => true,
  };
  return { deps, database, agent, config };
}

describe("restoring through the billing job's own wiring and the real publishRelease", () => {
  const step = async (w: ReturnType<typeof published>) => {
    restoreWorld = w;
    const notifier = createRecordingNotifier();
    return { summary: await serviceHoldStep(asClient(w.database))(notifier, NOW), notifier };
  };

  it("a release made before the fixed lines changed is still sent back to a business that paid again", async () => {
    const w = published();
    const { summary } = await step(w);
    expect(summary).toMatchObject({ restored: 1, failed: 0 });
    expect(w.agent.system_prompt).toBe(w.config.agent.system_prompt);
    expect(w.database.tables.agents![0]!.service_hold_since).toBeNull();
  });

  it("a restore brings back the recording notice and its tool", async () => {
    const w = published();
    await step(w);
    expect(w.agent.welcome_message).toContain(FIXED_LINES.recording_notice.en);
    expect(w.agent.tools).toContain(DECLINE());
  });

  it("a release from before the recording notice comes back without it; the owner cannot roll back to it", async () => {
    const w = published({ beforeNotice: true });
    expect(await publishRelease(w.deps as never, OUT, "rel-1", null, true)).toEqual({ ok: false, reason: "fixed_lines_changed" });
    expect(w.agent.welcome_message).toBe(HOLDING_GREETING);
    const { summary } = await step(w);
    expect(summary).toMatchObject({ restored: 1, failed: 0 });
    expect(w.agent.welcome_message).toBe("Thanks for calling Example Plumbing.");
    expect(w.agent.tools).not.toContain(DECLINE());
    expect(w.agent.tools).not.toEqual([]);
  });

  it("a restore that needs a person says why in the alert, and keeps the mark", async () => {
    const w = published({ missingTool: true });
    const { summary, notifier } = await step(w);
    expect(summary).toMatchObject({ restored: 0, failed: 1 });
    expect(notifier.sent.at(-1)!.dedupeKey).toBe(`service_switch_failed:restore:${OUT}:${new Date().toISOString().slice(0, 10)}:tool_missing`);
    expect(w.database.tables.agents![0]!.service_hold_since).not.toBeNull();
  });
});

describe("the job step under a publish, a failing provider and a slow run", () => {
  it("an owner's first publish between the read and the lease is not overwritten", async () => {
    const w = hold({ published: null });
    await w.run();
    w.tenants[OUT] = "in_service";
    w.releases.push("rel-owner");
    Object.assign(w.live.agent, { welcome_message: "Thanks for calling Acme.", system_prompt: "OWNER PUBLISHED", tools: ["lead"] });
    expect(await w.run()).toMatchObject({ restored: 0, deferred: 1, failed: 0 });
    expect(w.live.agent.system_prompt).toBe("OWNER PUBLISHED");
    expect(w.marks.size).toBe(1);
  });

  it.each(["publish_in_progress", "not_publishable"])("a restore refused as %s waits for the next run: mark kept, no alert", async (reason) => {
    const w = hold();
    await w.run();
    w.tenants[OUT] = "in_service";
    Object.assign(w.republishResult, { ok: false, reason });
    expect(await w.run()).toMatchObject({ restored: 0, deferred: 1, failed: 0 });
    expect(w.marks.size).toBe(1);
    expect(kinds(w)).not.toContain("service_switch_failed");
  });

  it("a business that lapsed again during the restore is left for the next run, which holds it: same mark, no alert", async () => {
    const w = hold();
    await w.run();
    const marked = [...w.marks];
    w.tenants[OUT] = "in_service";
    Object.assign(w.republishResult, { ok: false, reason: "not_in_service", onSend: () => void (w.tenants[OUT] = "lapsed") });
    expect(await w.run()).toMatchObject({ restored: 0, failed: 0 });
    expect(await w.run()).toMatchObject({ switched: 0, restored: 0, deferred: 0, failed: 0 });
    expect([...w.marks]).toEqual(marked);
    expect(w.live.agent).toMatchObject({ welcome_message: GREETING, system_prompt: HOLDING_PROMPT, tools: [] });
    expect(kinds(w)).not.toContain("service_switch_failed");
    expect(new Set(w.notifier.sent.map((n) => n.dedupeKey))).toEqual(new Set([`service_held:${OUT}:${NOW.toISOString()}`]));
  });

  it("while a publish holds the lease nothing is written; the lease is the publish one and is released", async () => {
    const w = hold();
    w.lease.taken = true;
    expect(await w.run()).toMatchObject({ switched: 0, deferred: 1, failed: 0 });
    expect(w.live.writes).toEqual([]);
    expect(w.marks.size).toBe(0);
    w.lease.taken = false;
    expect(await w.run()).toMatchObject({ switched: 1 });
    expect(w.lease.calls.slice(-2)).toEqual([`${SERVICE_RPC.jobLeaseAcquire}:agent-publish:agent-1`, `${SERVICE_RPC.jobLeaseRelease}:agent-publish:agent-1`]);
  });

  it("a lease that cannot be asked for is a failure staff hear about, not a quiet wait", async () => {
    const w = hold();
    w.lease.broken = true;
    expect(await w.run()).toMatchObject({ switched: 0, deferred: 0, failed: 1 });
    expect(w.live.writes).toEqual([]);
    expect(kinds(w)).toContain("service_switch_failed");
  });

  it("a write Phonic accepts but does not keep is a failed switch, found by reading the agent back", async () => {
    const w = hold();
    w.live.state.ignoreWrites = true;
    expect(await w.run()).toMatchObject({ switched: 0, failed: 1 });
    expect(kinds(w)).toContain("service_switch_failed");
  });

  it("stops starting agents when the time budget is spent, switching and restoring", async () => {
    const w = hold({ agents: 2 });
    const later = () => void (w.clock.now = new Date(w.clock.now.getTime() + 200_000));
    w.live.state.onWrite = later;
    expect(await w.run()).toMatchObject({ switched: 1, deferred: 1 });
    expect(w.marks.size).toBe(1);
    w.live.state.onWrite = () => undefined;
    await w.run();
    w.tenants[OUT] = "in_service";
    w.republishResult.onSend = later;
    expect(await w.run()).toMatchObject({ restored: 1, deferred: 1 });
    expect(w.marks.size).toBe(1);
  });
});

describe("the failed switch alert email (Q126)", () => {
  const mail = async (dedupeKey: string) => {
    const mails: string[] = [];
    await runPlatformAlertEmails({
      store: {
        listUndelivered: async () => [{ id: "a", kind: "service_switch_failed", tenantId: OUT, dedupeKey, createdAt: at(0) }],
        markDelivered: async () => undefined,
      },
      email: { configured: () => true, send: async (m: { text: string }) => (mails.push(m.text), { kind: "sent", id: "m" }) } as never,
      to: "staff@synthetic.test",
    });
    return mails[0]!;
  };

  it.each(["failWrites", "ignoreWrites"] as const)("a switch that was needed and failed (%s) says the agent may still answer as before", async (how) => {
    const w = hold();
    w.live.state[how] = true;
    await w.run();
    expect(await mail(w.notifier.sent.at(-1)!.dedupeKey)).toContain("could not be switched to the holding line, so it may still answer as before");
  });

  it("a recheck that fails on an agent already switched does not claim that, and has its own key so a later real failure is still sent", async () => {
    const w = hold();
    await w.run();
    const read = w.live.phonic.getAgent;
    w.live.phonic.getAgent = async () => ({ ok: false, reason: "unavailable" });
    expect(await w.run()).toMatchObject({ switched: 0, failed: 1 });
    const unchecked = w.notifier.sent.at(-1)!.dedupeKey;
    const text = await mail(unchecked);
    expect(text).toContain("could not be checked");
    expect(text).toContain("If it was already switched, callers still hear the holding line");
    expect(text).toContain("retried every 15 minutes");
    expect(text).not.toContain("could not be switched to the holding line");
    w.live.phonic.getAgent = read;
    w.live.state.failWrites = true;
    Object.assign(w.live.agent, { system_prompt: "PUBLISHED" });
    await w.run();
    expect(w.notifier.sent.at(-1)!.dedupeKey).not.toBe(unchecked);
  });
});

describe("the restore alert email", () => {
  it.each([
    ["transfer_changed", "owner publishes"],
    ["invalid_config", "owner publishes"],
    ["tool_missing", "Repair connection first"],
    ["push_failed", "check the Phonic key"],
    ["tool_conflict", "First check that no other environment (staging or production) uses the same Phonic organization, because it may need that tool. If none does, correct or delete the tool in the Phonic dashboard, then press Repair connection."],
  ])("says what to do for %s", async (reason, words) => {
    const mails: string[] = [];
    await runPlatformAlertEmails({
      store: {
        listUndelivered: async () => [{ id: "a", kind: "service_switch_failed", tenantId: OUT, dedupeKey: `service_switch_failed:restore:${OUT}:2026-12-21:${reason}`, createdAt: at(0) }],
        markDelivered: async () => undefined,
      },
      email: { configured: () => true, send: async (m: { text: string }) => (mails.push(m.text), { kind: "sent", id: "m" }) } as never,
      to: "staff@synthetic.test",
    });
    expect(mails[0]).toContain(`Reason: ${reason}`);
    expect(mails[0]).toContain(words);
  });
});

describe("the staff email", () => {
  it("gives the steps and a release date 14 days after the hold began, and says it is by hand", async () => {
    const mails: string[] = [];
    await runPlatformAlertEmails({
      store: {
        listUndelivered: async () => [{ id: "a", kind: "service_held", tenantId: OUT, dedupeKey: `service_held:${OUT}:2026-12-21T12:00:00.123456+00:00`, createdAt: at(0) }],
        markDelivered: async () => undefined,
      },
      email: { configured: () => true, send: async (m: { text: string }) => (mails.push(m.text), { kind: "sent", id: "m" }) } as never,
      to: "staff@synthetic.test",
    });
    expect(mails[0]).toContain("not before 2027-01-04");
    expect(mails[0]).toContain("forwarding is confirmed off");
    expect(mails[0]).toContain("never released automatically");
  });
});
