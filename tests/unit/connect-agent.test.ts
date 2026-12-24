import { describe, expect, it, vi } from "vitest";
import { createPhonicClient, type PhonicAgentReadBack, type PhonicResult, type PhonicToolRead, type PhonicWriter } from "@/integrations/phonic/client";
import { allToolDefinitions } from "@/modules/receptionist/compile";
import { agentIdOf, agentSlug, connectAgent, secretHash, type AgentRow, type ConnectDeps } from "@/modules/receptionist/connect";
import { HOLDING_GREETING, HOLDING_PROMPT } from "@/modules/receptionist/holding-lines";
import { providerTool, providerToolName } from "@/modules/receptionist/tool-names";
import { SERVICE_RPC } from "@/modules/receptionist/types";

const TENANT = "00000000-0000-4000-8000-000000000051";
const OTHER = "00000000-0000-4000-8000-000000000052";
const NEW_ID = agentIdOf(TENANT); // a business with no agent row yet gets this id
const ROW_ID = "00000000-0000-4000-8000-0000000000bb";
const LEASE = "00000000-0000-4000-8000-0000000000cc";
const NUMBER = "+15125550177";
const SECRET = "s3cret-value-not-real";
const BASE = "https://app.example.test";
// The project NAME is "main"; Phonic's project ID is something else (conversations carry the id).
const PROJECT_NAME = "main";
const PROJECT_ID = "proj_9f2c-id";
const TOOLS = allToolDefinitions(BASE).map((t) => t.name);

type Call = { op: string; arg?: unknown };
interface World {
  deps: ConnectDeps;
  calls: Call[];
  rpcs: { fn: string; args: Record<string, unknown> }[];
  tools: Map<string, Record<string, unknown>>;
}

function world(
  o: {
    row?: AgentRow | null;
    key?: boolean;
    base?: string;
    lease?: unknown;
    found?: PhonicResult<PhonicAgentReadBack>;
    create?: PhonicResult<{ id: string }>;
    update?: PhonicResult<null>;
    createTool?: PhonicResult<null>;
    /** Runs after each tool is created (the number of tools created so far): lets a test stall the attempt. */
    afterTool?: (created: number) => void;
    getTool?: PhonicResult<PhonicToolRead>;
    existingTools?: Record<string, Record<string, unknown>>;
    owner?: string | null;
    held?: boolean;
    revoke?: { data: unknown; error: { message: string } | null };
    connect?: { data: unknown; error: { message: string } | null };
    /** What tenant_may_spend_service answers (default: may spend, like an admin-created or a paid business). */
    spend?: { data: unknown; error: { message: string } | null };
  } = {},
): World {
  const calls: Call[] = [];
  const rpcs: World["rpcs"] = [];
  const tools = new Map<string, Record<string, unknown>>(Object.entries(o.existingTools ?? {}));
  const readBack = (id: string): PhonicAgentReadBack => ({ id, projectId: PROJECT_ID, project: PROJECT_NAME, generateWelcomeMessage: false, system_prompt: "", welcome_message: "", tools: [] });
  const phonic: PhonicWriter = {
    async getTool(name, project) {
      calls.push({ op: "getTool", arg: { name, project } });
      if (o.getTool) return o.getTool;
      const t = tools.get(name);
      return t ? { ok: true, data: { id: `tool_${name}`, fields: t } } : { ok: false, reason: "not_found" };
    },
    async createTool(project, tool) {
      calls.push({ op: "createTool", arg: { project, tool } });
      if (o.createTool && !o.createTool.ok) return o.createTool;
      tools.set(tool.name, tool);
      o.afterTool?.(calls.filter((c) => c.op === "createTool").length);
      return { ok: true, data: null };
    },
    async updateTool(id, tool) {
      calls.push({ op: "updateTool", arg: { id, tool } });
      return o.update && !o.update.ok ? o.update : { ok: true, data: null };
    },
    async updateAgent(id, body) {
      calls.push({ op: "updateAgent", arg: { id, body } });
      return o.update ?? { ok: true, data: null };
    },
    async createAgent(project, body) {
      calls.push({ op: "createAgent", arg: { project, body } });
      return o.create ?? { ok: true, data: { id: "agent_phonic_new" } };
    },
    async getAgent(nameOrId, project) {
      calls.push({ op: "getAgent", arg: { nameOrId, project } });
      // After a create the agent exists: the read-back by id answers with the project id.
      if (nameOrId === "agent_phonic_new") return { ok: true, data: readBack("agent_phonic_new") };
      return o.found ?? { ok: false, reason: "not_found" };
    },
  };
  const deps: ConnectDeps = {
    service: {
      async rpc(fn, args) {
        rpcs.push({ fn, args });
        if (fn === SERVICE_RPC.tenantMaySpend) return o.spend ?? { data: true, error: null };
        if (fn === SERVICE_RPC.jobLeaseAcquire) return { data: o.lease === undefined ? LEASE : o.lease, error: null };
        if (fn === SERVICE_RPC.agentConnect) return o.connect ?? { data: { state: "connected" }, error: null };
        if (fn === SERVICE_RPC.agentConnectRevoke) return o.revoke ?? { data: null, error: null };
        return { data: true, error: null };
      },
    },
    phonic,
    hasKey: async () => o.key ?? true,
    loadAgent: async () => o.row ?? null,
    agentOwner: async () => o.owner ?? null,
    numberHeld: async () => o.held ?? false,
    toolsBaseUrl: o.base ?? BASE,
    timezone: "America/Chicago",
    project: PROJECT_NAME,
    newSecret: () => SECRET,
    actor: "00000000-0000-4000-8000-0000000000dd",
  };
  return { deps, calls, rpcs, tools };
}
const ops = (w: World) => w.calls.map((c) => c.op);
const fns = (w: World) => w.rpcs.map((r) => r.fn);
const connectArgs = (w: World) => w.rpcs.find((r) => r.fn === SERVICE_RPC.agentConnect)!.args;
const argOf = <T>(w: World, op: string, n = 0) => w.calls.filter((c) => c.op === op)[n]!.arg as T;
const ACTIVE: AgentRow = { id: ROW_ID, status: "active", providerAgentId: "agent_phonic_live", providerProject: PROJECT_ID, number: NUMBER };

describe("connectAgent: a business that has not paid", () => {
  const UNPAID = { data: false, error: null };
  it("an unpaid self-created business is refused with payment_required before the lease and with 0 Phonic calls", async () => {
    const w = world({ spend: UNPAID });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "payment_required", changed: false });
    expect(w.calls).toEqual([]);
    expect(w.rpcs).toEqual([{ fn: SERVICE_RPC.tenantMaySpend, args: { p_tenant: TENANT } }]);
  });
  it("a number change on an active unpaid business is refused too", async () => {
    const w = world({ spend: UNPAID, row: ACTIVE });
    expect(await connectAgent(w.deps, TENANT, "+15125550188")).toEqual({ ok: false, reason: "payment_required", changed: false });
    expect(w.calls).toEqual([]);
  });
  it("an admin-created or paid business (the database says it may spend) connects as before", async () => {
    const w = world({ spend: { data: true, error: null } });
    expect((await connectAgent(w.deps, TENANT, NUMBER)).ok).toBe(true);
    expect(fns(w)[0]).toBe(SERVICE_RPC.tenantMaySpend);
  });
  it("repair is exempt: no spend check at all", async () => {
    const w = world({ spend: UNPAID, row: ACTIVE });
    expect((await connectAgent(w.deps, TENANT, null, { repair: true })).ok).toBe(true);
    expect(fns(w)).not.toContain(SERVICE_RPC.tenantMaySpend);
  });
  it("an answer it cannot read (a database error, or not true) fails closed with nothing written", async () => {
    for (const spend of [{ data: null, error: { message: "boom" } }, { data: null, error: null }, { data: "true", error: null }]) {
      const w = world({ spend });
      expect((await connectAgent(w.deps, TENANT, NUMBER)).ok).toBe(false);
      expect(w.calls).toEqual([]);
      expect(fns(w)).toEqual([SERVICE_RPC.tenantMaySpend]);
    }
  });
  it("the key check still comes first", async () => {
    const w = world({ spend: UNPAID, key: false });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "no_key", changed: false });
    expect(w.rpcs).toEqual([]);
  });
});

describe("connectAgent", () => {
  it("fresh: lease, look by slug (none), create the holding agent, read the project id, revoke nothing, write all eight tools with the bearer, one database call with only the hash", async () => {
    const w = world();
    const out = await connectAgent(w.deps, TENANT, NUMBER);
    expect(out).toEqual({ ok: true, value: { state: "connected", agentId: NEW_ID } });
    expect(ops(w)).toEqual(["getAgent", "createAgent", "getAgent", ...TOOLS.map(() => "getTool"), ...TOOLS.map(() => "createTool")]);
    expect(fns(w)).toEqual([SERVICE_RPC.tenantMaySpend, SERVICE_RPC.jobLeaseAcquire, SERVICE_RPC.agentConnect, SERVICE_RPC.jobLeaseRelease]); // no row yet: nothing to revoke
    expect(argOf<{ nameOrId: string; project: string }>(w, "getAgent")).toEqual({ nameOrId: agentSlug(TENANT), project: "main" });
    expect(agentSlug(TENANT)).toBe(`oiee-${TENANT}`);
    expect(agentSlug(TENANT)).toMatch(/^[a-z0-9-]+$/);
    const { project, body } = argOf<{ project: string; body: Record<string, unknown> }>(w, "createAgent");
    expect(project).toBe("main");
    expect(body).toEqual({
      name: agentSlug(TENANT),
      timezone: "America/Chicago",
      phone_number: "custom",
      custom_phone_numbers: [NUMBER],
      generate_welcome_message: false,
      welcome_message: HOLDING_GREETING,
      system_prompt: HOLDING_PROMPT,
      tools: [],
    });
    // Every tool of this business carries the literal bearer and a name made from our agent id; none is sent with a type on a PATCH.
    // A tool is looked up in the project NAME (an id would read as "not found" there).
    expect(w.calls.filter((c) => c.op === "getTool").every((c) => (c.arg as { project: string }).project === "main")).toBe(true);
    const created = w.calls.filter((c) => c.op === "createTool").map((c) => (c.arg as { project: string; tool: Record<string, unknown> }));
    expect(created.map((c) => c.tool.name).sort()).toEqual(TOOLS.map((n) => providerToolName(n, NEW_ID)).sort());
    for (const c of created) {
      expect(c.project).toBe("main");
      expect(c.tool.endpoint_headers).toEqual({ Authorization: `Bearer ${NEW_ID}.${SECRET}` });
      expect(String(c.tool.endpoint_url)).toMatch(/^https:\/\/app\.example\.test\/api\/tools\/[a-z_]+$/); // the route keeps the plain name
    }
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(connectArgs(w)).toEqual({
      p_tenant_id: TENANT,
      p_agent_id: NEW_ID,
      p_provider_project: PROJECT_ID,
      p_provider_project_name: "main",
      p_provider_agent_id: "agent_phonic_new",
      p_number: NUMBER,
      p_secret_hash: secretHash(SECRET),
      p_actor: "00000000-0000-4000-8000-0000000000dd",
      p_lease: LEASE,
    });
    expect(JSON.stringify([w.rpcs, out])).not.toContain(SECRET);
  });

  it("a draft row keeps its id: the revoke, the bearer, the tool names and the database call all use it", async () => {
    const w = world({ row: { id: ROW_ID, status: "draft", providerAgentId: "agent_demo_placeholder", providerProject: "proj_demo_placeholder", number: null } });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toMatchObject({ ok: true, value: { agentId: ROW_ID } });
    expect(fns(w)).toEqual([SERVICE_RPC.tenantMaySpend, SERVICE_RPC.jobLeaseAcquire, SERVICE_RPC.agentConnectRevoke, SERVICE_RPC.agentConnect, SERVICE_RPC.jobLeaseRelease]);
    expect(w.rpcs[2]!.args).toEqual({ p_tenant_id: TENANT, p_agent_id: ROW_ID, p_lease: LEASE, p_actor: "00000000-0000-4000-8000-0000000000dd" });
    const first = argOf<{ tool: Record<string, unknown> }>(w, "createTool").tool;
    expect(first.endpoint_headers).toEqual({ Authorization: `Bearer ${ROW_ID}.${SECRET}` });
    expect(String(first.name).endsWith(`_${ROW_ID.replace(/-/g, "").slice(0, 12)}`)).toBe(true);
    expect(connectArgs(w).p_agent_id).toBe(ROW_ID);
  });

  it("the old credential is revoked BEFORE any tool is written, and the new hash is stored only after every tool", async () => {
    const w = world({ row: { id: ROW_ID, status: "draft", providerAgentId: "x", providerProject: "y", number: null } });
    const order: string[] = [];
    const rpc = w.deps.service.rpc.bind(w.deps.service);
    w.deps.service.rpc = async (fn, args) => (order.push(fn), rpc(fn, args));
    const create = w.deps.phonic.createTool.bind(w.deps.phonic);
    w.deps.phonic.createTool = async (p, t) => (order.push("createTool"), create(p, t));
    await connectAgent(w.deps, TENANT, NUMBER);
    const first = order.indexOf("createTool");
    expect(order.indexOf(SERVICE_RPC.agentConnectRevoke)).toBeLessThan(first);
    expect(order.indexOf(SERVICE_RPC.agentConnect)).toBeGreaterThan(order.lastIndexOf("createTool"));
  });

  it("retry after a crash: the agent found by slug gets the SAME holding body as a new one, and the tools are written again", async () => {
    const w = world({ found: { ok: true, data: { id: "agent_phonic_left", projectId: PROJECT_ID, project: "main", generateWelcomeMessage: null, system_prompt: "old", welcome_message: "old", tools: ["x"] } } });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toMatchObject({ ok: true });
    expect(ops(w).slice(0, 2)).toEqual(["getAgent", "updateAgent"]); // one read: the id and the project id come from it
    expect(ops(w)).not.toContain("createAgent");
    const { id, body } = argOf<{ id: string; body: Record<string, unknown> }>(w, "updateAgent");
    expect(id).toBe("agent_phonic_left");
    expect(body).toEqual({ timezone: "America/Chicago", phone_number: "custom", custom_phone_numbers: [NUMBER], generate_welcome_message: false, welcome_message: HOLDING_GREETING, system_prompt: HOLDING_PROMPT, tools: [] });
    expect(connectArgs(w).p_provider_agent_id).toBe("agent_phonic_left");
    expect(connectArgs(w).p_provider_project).toBe(PROJECT_ID);
  });

  it("Q154: connect creates, and a later connect of the same tools updates, each tool with both speech flags", async () => {
    const fresh = world();
    expect(await connectAgent(fresh.deps, TENANT, NUMBER)).toMatchObject({ ok: true });
    const held = world({ existingTools: Object.fromEntries(TOOLS.map((n) => [providerToolName(n, NEW_ID), { type: "custom_webhook", endpoint_url: `${BASE}/api/tools/${n}` }])) });
    expect(await connectAgent(held.deps, TENANT, NUMBER)).toMatchObject({ ok: true });
    for (const [w, op] of [[fresh, "createTool"], [held, "updateTool"]] as const) {
      const written = w.calls.filter((c) => c.op === op).map((c) => (c.arg as { tool: Record<string, unknown> }).tool);
      expect(written).toHaveLength(TOOLS.length);
      for (const t of written) expect([typeof t.require_speech_before_tool_call, typeof t.uninterruptible]).toEqual(["boolean", "boolean"]);
    }
  });

  it("an existing tool of this business is updated by id with the new header and no type; one on another origin is a conflict", async () => {
    const name = providerToolName("knowledge", NEW_ID);
    const mine = world({ existingTools: { [name]: { type: "custom_webhook", endpoint_url: `${BASE}/api/tools/knowledge` } } });
    expect(await connectAgent(mine.deps, TENANT, NUMBER)).toMatchObject({ ok: true });
    const update = argOf<{ id: string; tool: Record<string, unknown> }>(mine, "updateTool");
    expect(update.id).toBe(`tool_${name}`);
    expect(update.tool).not.toHaveProperty("type");
    expect(update.tool.endpoint_headers).toEqual({ Authorization: `Bearer ${NEW_ID}.${SECRET}` });
    const other = world({ existingTools: { [name]: { type: "custom_webhook", endpoint_url: "https://elsewhere.example.test/api/tools/knowledge" } } });
    expect(await connectAgent(other.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "tool_conflict", changed: true });
    expect(ops(other)).not.toContain("updateTool");
    expect(fns(other)).not.toContain(SERVICE_RPC.agentConnect);
    expect(await connectAgent(world({ createTool: { ok: false, reason: "conflict" } }).deps, TENANT, NUMBER)).toMatchObject({ ok: false, reason: "tool_conflict" });
  });

  it.each([
    ["of another type at our own address", { type: "custom_websocket", endpoint_url: `${BASE}/api/tools/text_consent` }],
    ["at another address", { type: "custom_webhook", endpoint_url: "https://elsewhere.example.test/api/tools/text_consent" }],
  ])("a LAST tool %s refuses repair and connect before the revoke and before any tool write (Q94)", async (_what, held) => {
    expect(TOOLS.at(-1)).toBe("text_consent");
    const existingTools: Record<string, Record<string, unknown>> = Object.fromEntries(
      TOOLS.map((n) => [providerToolName(n, ROW_ID), { type: "custom_webhook", endpoint_url: `${BASE}/api/tools/${n}` }]),
    );
    existingTools[providerToolName("text_consent", ROW_ID)] = held;
    const repair = world({ row: ACTIVE, existingTools });
    const repaired = await connectAgent(repair.deps, TENANT, null, { repair: true });
    const draft = world({ row: { ...ACTIVE, status: "draft" }, existingTools });
    const connected = await connectAgent(draft.deps, TENANT, NUMBER);
    for (const w of [repair, draft]) {
      expect(fns(w)).not.toContain(SERVICE_RPC.agentConnectRevoke);
      expect(ops(w)).not.toContain("updateTool");
      expect(ops(w)).not.toContain("createTool");
    }
    expect(repaired).toEqual({ ok: false, reason: "tool_conflict", changed: true, numberOnly: true });
    expect(connected).toEqual({ ok: false, reason: "tool_conflict", changed: true });
  });

  it("a slug whose agent another business holds is never touched: no write anywhere", async () => {
    const w = world({ found: { ok: true, data: { id: "agent_phonic_theirs", projectId: PROJECT_ID, project: "main", generateWelcomeMessage: null, system_prompt: null, welcome_message: null, tools: [] } }, owner: OTHER });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "agent_taken", changed: false });
    expect(ops(w)).toEqual(["getAgent"]);
    expect(fns(w)).toEqual([SERVICE_RPC.tenantMaySpend, SERVICE_RPC.jobLeaseAcquire, SERVICE_RPC.jobLeaseRelease]);
  });

  it("a number another row holds is refused before any Phonic call; the database refusal maps the same way", async () => {
    const w = world({ held: true });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "number_unavailable", changed: false });
    expect(w.calls).toEqual([]);
    const w2 = world({ connect: { data: null, error: { message: "number_unavailable" } } });
    expect(await connectAgent(w2.deps, TENANT, NUMBER)).toMatchObject({ ok: false, reason: "number_unavailable", changed: true });
    expect(fns(w2).at(-1)).toBe(SERVICE_RPC.jobLeaseRelease);
  });

  it("the lease token goes to the database; a lost lease is in_progress and is not reported as an unchanged connect", async () => {
    const w = world({ connect: { data: null, error: { message: "lease_lost" } } });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toMatchObject({ ok: false, reason: "in_progress" });
    expect(connectArgs(w).p_lease).toBe(LEASE);
  });

  it("each Phonic answer has its own reason, and 'changed' is true only when something may have been written", async () => {
    const f = (create: PhonicResult<{ id: string }>) => connectAgent(world({ create }).deps, TENANT, NUMBER);
    expect(await f({ ok: false, reason: "invalid_request" })).toEqual({ ok: false, reason: "rejected", changed: false });
    expect(await f({ ok: false, reason: "conflict" })).toEqual({ ok: false, reason: "conflict", changed: false });
    expect(await f({ ok: false, reason: "unauthorized" })).toEqual({ ok: false, reason: "key_refused", changed: false });
    expect(await f({ ok: false, reason: "unavailable" })).toEqual({ ok: false, reason: "phonic_unavailable", changed: true });
    expect(await f({ ok: false, reason: "invalid_response" })).toEqual({ ok: false, reason: "unreadable", changed: true });
    // An agent that was deleted in Phonic: its own reason, and nothing was written.
    expect(await connectAgent(world({ row: ACTIVE, update: { ok: false, reason: "not_found" } }).deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "agent_gone", changed: false, numberOnly: true });
    // Not knowing whether it exists is not a reason to create a second one.
    const w = world({ found: { ok: false, reason: "unavailable" } });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "phonic_unavailable", changed: false });
    expect(ops(w)).toEqual(["getAgent"]);
    // A tool that fails halfway after the revoke: changed, and the database is never asked to store a hash.
    const half = world({ row: ACTIVE, createTool: { ok: false, reason: "unavailable" } });
    expect(await connectAgent(half.deps, TENANT, NUMBER, { repair: true })).toEqual({ ok: false, reason: "phonic_unavailable", changed: true });
    expect(fns(half)).not.toContain(SERVICE_RPC.agentConnect);
  });

  it("no key: nothing is called, not even the lease; no app address and a bad number are refused first", async () => {
    const w = world({ key: false });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "no_key", changed: false });
    expect(w.calls).toEqual([]);
    expect(w.rpcs).toEqual([]);
    expect(await connectAgent(world({ base: "" }).deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "no_base_url", changed: false });
    expect(await connectAgent(world().deps, TENANT, "5125550177")).toEqual({ ok: false, reason: "invalid_number", changed: false });
  });

  it("another admin holds the lease: in_progress, nothing is called", async () => {
    const w = world({ lease: null });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "in_progress", changed: false });
    expect(w.calls).toEqual([]);
    expect(fns(w)).toEqual([SERVICE_RPC.tenantMaySpend, SERVICE_RPC.jobLeaseAcquire]);
  });

  it("an active agent is never replaced: only its number moves, no secret, no tool, no revoke", async () => {
    const w = world({ row: ACTIVE });
    expect((await connectAgent(w.deps, TENANT, NUMBER)).ok).toBe(true);
    expect(ops(w)).toEqual(["updateAgent"]);
    expect(argOf<{ body: unknown }>(w, "updateAgent").body).toEqual({ phone_number: "custom", custom_phone_numbers: [NUMBER] });
    expect(fns(w)).not.toContain(SERVICE_RPC.agentConnectRevoke);
    expect(connectArgs(w)).toMatchObject({ p_agent_id: ROW_ID, p_provider_agent_id: "agent_phonic_live", p_provider_project: PROJECT_ID, p_secret_hash: null, p_lease: LEASE });
  });

  it("repair: an active agent gets a new secret and every tool again; the agent itself is never written", async () => {
    const w = world({ row: ACTIVE });
    const out = await connectAgent(w.deps, TENANT, NUMBER, { repair: true });
    expect(out).toEqual({ ok: true, value: { state: "connected", agentId: ROW_ID } }); // the database's own answer says 'repaired'; here the fake says connected
    // The agent's number is written first (a 404 says it is gone; a change that timed out after Phonic applied it is put right); nothing else of the agent is.
    expect(w.calls.filter((c) => c.op === "updateAgent" || c.op === "createAgent" || c.op === "getAgent")).toEqual([{ op: "updateAgent", arg: { id: "agent_phonic_live", body: { phone_number: "custom", custom_phone_numbers: [NUMBER] } } }]);
    expect(ops(w).indexOf("updateAgent")).toBeLessThan(ops(w).indexOf("getTool"));
    expect(fns(w)).toEqual([SERVICE_RPC.jobLeaseAcquire, SERVICE_RPC.agentConnectRevoke, SERVICE_RPC.agentConnect, SERVICE_RPC.jobLeaseRelease]);
    expect(w.calls.filter((c) => c.op === "createTool")).toHaveLength(TOOLS.length);
    expect(connectArgs(w)).toMatchObject({ p_agent_id: ROW_ID, p_secret_hash: secretHash(SECRET), p_provider_agent_id: "agent_phonic_live" });
    // A repair of an agent that does not exist or is a draft is refused.
    expect(await connectAgent(world({ row: null }).deps, TENANT, null, { repair: true })).toEqual({ ok: false, reason: "no_agent", changed: false });
    expect(await connectAgent(world({ row: { ...ACTIVE, status: "draft" } }).deps, TENANT, null, { repair: true })).toEqual({ ok: false, reason: "no_agent", changed: false });
  });

  it.each([false, true])("Q88: repair passes the foreign tool check for decline_recording (Phonic already holds it: %s)", async (holds) => {
    const decline = providerToolName("decline_recording", ROW_ID);
    const ours = allToolDefinitions(BASE).map((d) => providerTool(d, ROW_ID));
    // A business connected before Q88 has every tool but this one.
    const w = world({ row: ACTIVE, existingTools: Object.fromEntries(ours.filter((t) => holds || t.name !== decline).map((t) => [t.name, t as unknown as Record<string, unknown>])) });
    expect(await connectAgent(w.deps, TENANT, NUMBER, { repair: true })).toMatchObject({ ok: true });
    expect(w.calls.filter((c) => c.op === "createTool").map((c) => (c.arg as { tool: { name: string } }).tool.name)).toEqual(holds ? [] : [decline]);
    expect(w.calls.filter((c) => c.op === "updateTool")).toHaveLength(TOOLS.length - (holds ? 0 : 1));
  });

  it("repair takes the number from the row read AFTER the lease: none is no_number, one another admin just set is the one written", async () => {
    const none = world({ row: { ...ACTIVE, number: null } });
    expect(await connectAgent(none.deps, TENANT, null, { repair: true })).toEqual({ ok: false, reason: "no_number", changed: false });
    expect(none.calls).toEqual([]);
    const NEWER = "+15125550999";
    const w = world({ row: { ...ACTIVE, number: NEWER } });
    expect((await connectAgent(w.deps, TENANT, null, { repair: true })).ok).toBe(true);
    expect(argOf<{ body: unknown }>(w, "updateAgent").body).toEqual({ phone_number: "custom", custom_phone_numbers: [NEWER] });
    expect(connectArgs(w).p_number).toBe(NEWER);
    // A typed number on a normal connect is untouched by all this.
    const typed = world({ row: ACTIVE });
    await connectAgent(typed.deps, TENANT, "+15125550123");
    expect(connectArgs(typed).p_number).toBe("+15125550123");
  });

  it("a repair that fails at the number write leaves the tools and credential as they were (numberOnly); a later tool failure does not", async () => {
    const w = world({ row: ACTIVE, update: { ok: false, reason: "unavailable" } });
    expect(await connectAgent(w.deps, TENANT, null, { repair: true })).toEqual({ ok: false, reason: "phonic_unavailable", changed: true, numberOnly: true });
    expect(fns(w)).not.toContain(SERVICE_RPC.agentConnectRevoke);
  });

  it("a repair whose revoke is refused (one transaction, nothing revoked) still says publishing is not affected", async () => {
    const w = world({ row: ACTIVE, revoke: { data: null, error: { message: "lease_lost" } } });
    expect(await connectAgent(w.deps, TENANT, null, { repair: true })).toEqual({ ok: false, reason: "in_progress", changed: true, numberOnly: true });
  });

  it("time spent waiting for the lease counts against the write window: no Phonic write is made", async () => {
    const real = Date.now();
    let skew = 0;
    const now = vi.spyOn(Date, "now").mockImplementation(() => real + skew);
    try {
      const w = world({ row: ACTIVE });
      const rpc = w.deps.service.rpc.bind(w.deps.service);
      w.deps.service.rpc = async (fn, args) => {
        const r = await rpc(fn, args);
        if (fn === SERVICE_RPC.jobLeaseAcquire) skew = 100_000; // the lease call took 100 s
        return r;
      };
      expect(await connectAgent(w.deps, TENANT, NUMBER)).toMatchObject({ ok: false, reason: "timed_out", changed: false });
      expect(w.calls).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });

  it("repair of an agent that Phonic no longer has says so, and writes no tool and revokes nothing", async () => {
    const w = world({ row: ACTIVE, update: { ok: false, reason: "not_found" } });
    expect(await connectAgent(w.deps, TENANT, null, { repair: true })).toEqual({ ok: false, reason: "agent_gone", changed: false, numberOnly: true });
    expect(ops(w)).toEqual(["updateAgent"]);
    expect(fns(w)).not.toContain(SERVICE_RPC.agentConnectRevoke);
  });

  it("a stalled attempt writes nothing to Phonic once its lease may be gone (a second repair finished meanwhile)", async () => {
    const real = Date.now();
    let skew = 0;
    const now = vi.spyOn(Date, "now").mockImplementation(() => real + skew);
    try {
      // A stalls after its third tool: 100 s pass, so the lease (120 s) could have been taken over by a second repair.
      const a = world({ row: ACTIVE, afterTool: (n) => { if (n === 3) skew = 100_000; } });
      const out = await connectAgent(a.deps, TENANT, NUMBER, { repair: true });
      expect(out).toEqual({ ok: false, reason: "timed_out", changed: true });
      expect(a.calls.filter((c) => c.op === "createTool" || c.op === "updateTool")).toHaveLength(3);
      expect(fns(a)).not.toContain(SERVICE_RPC.agentConnect); // and no hash is stored: publishing stays off
      expect(fns(a).at(-1)).toBe(SERVICE_RPC.jobLeaseRelease);
    } finally {
      now.mockRestore();
    }
  });

  it("a failed first connect and its retry use the same agent id, so the retry reuses the tools it left", async () => {
    const first = world({ createTool: { ok: false, reason: "unavailable" } });
    expect(await connectAgent(first.deps, TENANT, NUMBER)).toMatchObject({ ok: false });
    const second = world({ existingTools: Object.fromEntries(TOOLS.map((n) => [providerToolName(n, NEW_ID), { endpoint_url: `${BASE}/api/tools/${n}` }])) });
    const out = await connectAgent(second.deps, TENANT, NUMBER);
    expect(out).toMatchObject({ ok: true, value: { agentId: NEW_ID } });
    expect(second.calls.filter((c) => c.op === "createTool")).toHaveLength(0);
    expect(second.calls.filter((c) => c.op === "updateTool")).toHaveLength(TOOLS.length);
  });

  it("a disabled row is refused; a database that cannot be read fails closed", async () => {
    expect(await connectAgent(world({ row: { id: ROW_ID, status: "disabled", providerAgentId: "a", providerProject: "p", number: null } }).deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "not_connectable", changed: false });
    const w = world();
    w.deps.loadAgent = async () => {
      throw new Error("db down");
    };
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "failed", changed: false });
    expect(fns(w).at(-1)).toBe(SERVICE_RPC.jobLeaseRelease);
  });
});

describe("Phonic client: createAgent and getAgent (fetch seam)", () => {
  type Seen = { url: string; method: string; body: unknown };
  const make = (statuses: number[], seen: Seen[], payload: unknown = {}) =>
    createPhonicClient({
      apiKey: "pk_test_not_real",
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : undefined });
        return new Response(JSON.stringify(payload), { status: statuses.shift() ?? 200 });
      }) as unknown as typeof fetch,
    });

  it("createAgent is POST /agents?project= and returns the id; errors reuse the mapping", async () => {
    const seen: Seen[] = [];
    expect(await make([201], seen, { id: "agent_1", name: "x" }).createAgent("main", { name: "x" })).toEqual({ ok: true, data: { id: "agent_1" } });
    expect(seen[0]).toEqual({ url: "https://api.phonic.ai/v1/agents?project=main", method: "POST", body: { name: "x" } });
    expect(await make([400], []).createAgent("main", {})).toEqual({ ok: false, reason: "invalid_request" });
    expect(await make([409], []).createAgent("main", {})).toEqual({ ok: false, reason: "conflict" });
    expect(await make([201], [], { name: "no id" }).createAgent("main", {})).toEqual({ ok: false, reason: "invalid_response" });
  });

  it("getAgent returns the id, the project id and the project name; a slug finds it with the project; 404 is not_found", async () => {
    const seen: Seen[] = [];
    const got = await make([200], seen, { agent: { id: "a1", project: { id: "proj_1", name: "main" } } }).getAgent("oiee-t", "main");
    expect(got).toMatchObject({ ok: true, data: { id: "a1", projectId: "proj_1", project: "main" } });
    expect(seen[0]).toMatchObject({ url: "https://api.phonic.ai/v1/agents/oiee-t?project=main", method: "GET" });
    expect(await make([404], []).getAgent("x")).toEqual({ ok: false, reason: "not_found" });
    expect(await make([200], [], { agent: { project: { id: "p" } } }).getAgent("a1")).toEqual({ ok: false, reason: "invalid_response" });
  });
});
