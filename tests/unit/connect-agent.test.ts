import { describe, expect, it } from "vitest";
import { createPhonicClient, type PhonicAgentAdmin, type PhonicResult, type PhonicWriter } from "@/integrations/phonic/client";
import { agentSlug, connectAgent, secretHash, type AgentRow, type ConnectDeps } from "@/modules/receptionist/connect";
import { HOLDING_GREETING, HOLDING_PROMPT } from "@/modules/receptionist/holding-lines";
import { SERVICE_RPC } from "@/modules/receptionist/types";

const TENANT = "00000000-0000-4000-8000-000000000051";
const OTHER = "00000000-0000-4000-8000-000000000052";
const NEW_ID = "00000000-0000-4000-8000-0000000000aa";
const ROW_ID = "00000000-0000-4000-8000-0000000000bb";
const LEASE = "00000000-0000-4000-8000-0000000000cc";
const NUMBER = "+15125550177";
const SECRET = "s3cret-value-not-real";
// The project NAME is "main"; Phonic's project ID is something else (conversations carry the id).
const PROJECT_NAME = "main";
const PROJECT_ID = "proj_9f2c-id";

type Call = { op: string; arg?: unknown };
interface World {
  deps: ConnectDeps;
  calls: Call[];
  rpcs: { fn: string; args: Record<string, unknown> }[];
}

function world(
  o: {
    row?: AgentRow | null;
    key?: boolean;
    lease?: unknown;
    find?: PhonicResult<{ id: string; projectId: string }>;
    create?: PhonicResult<{ id: string }>;
    update?: PhonicResult<null>;
    owner?: string | null;
    held?: boolean;
    connect?: { data: unknown; error: { message: string } | null };
  } = {},
): World {
  const calls: Call[] = [];
  const rpcs: World["rpcs"] = [];
  const find = o.find ?? { ok: false, reason: "not_found" };
  const phonic: Pick<PhonicWriter, "updateAgent"> & PhonicAgentAdmin = {
    async updateAgent(project, id, body) {
      calls.push({ op: "update", arg: { project, id, body } });
      return o.update ?? { ok: true, data: null };
    },
    async createAgent(project, body) {
      calls.push({ op: "create", arg: { project, body } });
      return o.create ?? { ok: true, data: { id: "agent_phonic_new" } };
    },
    async findAgent(project, nameOrId) {
      calls.push({ op: "find", arg: { project, nameOrId } });
      // After a create the agent exists: the read-back by id answers with the project id.
      if (nameOrId === "agent_phonic_new") return { ok: true, data: { id: "agent_phonic_new", projectId: PROJECT_ID } };
      return find;
    },
  };
  const deps: ConnectDeps = {
    service: {
      async rpc(fn, args) {
        rpcs.push({ fn, args });
        if (fn === SERVICE_RPC.jobLeaseAcquire) return { data: o.lease === undefined ? LEASE : o.lease, error: null };
        if (fn === SERVICE_RPC.agentConnect) return o.connect ?? { data: { state: "connected" }, error: null };
        return { data: true, error: null };
      },
    },
    phonic,
    hasKey: async () => o.key ?? true,
    loadAgent: async () => o.row ?? null,
    agentOwner: async () => o.owner ?? null,
    numberHeld: async () => o.held ?? false,
    timezone: "America/Chicago",
    project: PROJECT_NAME,
    newId: () => NEW_ID,
    newSecret: () => SECRET,
    actor: "00000000-0000-4000-8000-0000000000dd",
  };
  return { deps, calls, rpcs };
}
const ops = (w: World) => w.calls.map((c) => c.op);
const fns = (w: World) => w.rpcs.map((r) => r.fn);
const connectArgs = (w: World) => w.rpcs.find((r) => r.fn === SERVICE_RPC.agentConnect)!.args;
const body = (w: World, op: string) => (w.calls.find((c) => c.op === op)!.arg as { body: Record<string, unknown> }).body;

describe("connectAgent", () => {
  it("fresh: lease, find by slug (none), create with the holding agent, read the project id back, then one database call with only the hash", async () => {
    const w = world();
    const out = await connectAgent(w.deps, TENANT, NUMBER);
    expect(out).toEqual({ ok: true, value: { state: "connected", agentId: NEW_ID } });
    expect(ops(w)).toEqual(["find", "create", "find"]);
    expect(fns(w)).toEqual([SERVICE_RPC.jobLeaseAcquire, SERVICE_RPC.agentConnect, SERVICE_RPC.jobLeaseRelease]);
    expect((w.calls[0]!.arg as { nameOrId: string }).nameOrId).toBe(agentSlug(TENANT));
    expect(agentSlug(TENANT)).toBe(`oiee-${TENANT}`);
    expect(agentSlug(TENANT)).toMatch(/^[a-z0-9-]+$/);
    const created = body(w, "create");
    expect(created).toMatchObject({
      slug: agentSlug(TENANT),
      phone_number: "custom",
      custom_phone_numbers: [NUMBER],
      generate_welcome_message: false,
      welcome_message: HOLDING_GREETING,
      system_prompt: HOLDING_PROMPT,
      tools: [],
      timezone: "America/Chicago",
    });
    expect(created.template_variables).toEqual({ tool_secret: `${NEW_ID}.${SECRET}` });
    expect((w.calls[1]!.arg as { project: string }).project).toBe("main");
    // The database gets the project id (what conversations carry) and the name (what the list call sends), the hash, and no secret.
    expect(connectArgs(w)).toEqual({
      p_tenant_id: TENANT,
      p_agent_id: NEW_ID,
      p_provider_project: PROJECT_ID,
      p_provider_project_name: "main",
      p_provider_agent_id: "agent_phonic_new",
      p_number: NUMBER,
      p_secret_hash: secretHash(SECRET),
      p_actor: "00000000-0000-4000-8000-0000000000dd",
    });
    expect(JSON.stringify([w.rpcs, out])).not.toContain(SECRET);
    expect(secretHash(SECRET)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a draft row (the demo seed's placeholder) keeps its id: the token and the database call use it", async () => {
    const w = world({ row: { id: ROW_ID, status: "draft", providerAgentId: "agent_demo_placeholder", providerProject: "proj_demo_placeholder" } });
    const out = await connectAgent(w.deps, TENANT, NUMBER);
    expect(out).toMatchObject({ ok: true, value: { agentId: ROW_ID } });
    expect(body(w, "create").template_variables).toEqual({ tool_secret: `${ROW_ID}.${SECRET}` });
    expect(connectArgs(w).p_agent_id).toBe(ROW_ID);
    expect(connectArgs(w).p_provider_agent_id).toBe("agent_phonic_new");
  });

  it("retry after a crash: finds the agent by slug, sets a new secret and the number on it, creates nothing", async () => {
    const w = world({ find: { ok: true, data: { id: "agent_phonic_left", projectId: PROJECT_ID } } });
    const out = await connectAgent(w.deps, TENANT, NUMBER);
    expect(out.ok).toBe(true);
    expect(ops(w)).toEqual(["find", "update", "find"]);
    expect(w.calls[1]!.arg).toMatchObject({ project: "main", id: "agent_phonic_left", body: { phone_number: "custom", custom_phone_numbers: [NUMBER], template_variables: { tool_secret: `${NEW_ID}.${SECRET}` } } });
    // Nothing else about the agent is rewritten on a retry.
    expect(Object.keys(body(w, "update")).sort()).toEqual(["custom_phone_numbers", "phone_number", "template_variables"]);
    expect(connectArgs(w).p_provider_agent_id).toBe("agent_phonic_left");
  });

  it("a slug whose agent another business holds is never touched: no write anywhere", async () => {
    const w = world({ find: { ok: true, data: { id: "agent_phonic_theirs", projectId: PROJECT_ID } }, owner: OTHER });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "agent_taken" });
    expect(ops(w)).toEqual(["find"]);
    expect(fns(w)).toEqual([SERVICE_RPC.jobLeaseAcquire, SERVICE_RPC.jobLeaseRelease]);
  });

  it("an agent found by slug that this business already holds is reused (no second agent)", async () => {
    const w = world({ row: { id: ROW_ID, status: "draft", providerAgentId: "agent_phonic_left", providerProject: PROJECT_ID }, find: { ok: true, data: { id: "agent_phonic_left", projectId: PROJECT_ID } }, owner: TENANT });
    expect((await connectAgent(w.deps, TENANT, NUMBER)).ok).toBe(true);
    expect(ops(w)).not.toContain("create");
  });

  it("a number another row holds is refused before any Phonic call; the database refusal maps the same way", async () => {
    const w = world({ held: true });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "number_unavailable" });
    expect(w.calls).toEqual([]);
    const w2 = world({ connect: { data: null, error: { message: "number_unavailable" } } });
    expect(await connectAgent(w2.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "number_unavailable" });
    expect(fns(w2).at(-1)).toBe(SERVICE_RPC.jobLeaseRelease);
  });

  it("Phonic 400 on create is rejected, 409 is conflict, 401 is key_refused, a 500 while looking is unavailable and creates nothing", async () => {
    expect(await connectAgent(world({ create: { ok: false, reason: "invalid_request" } }).deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "rejected" });
    expect(await connectAgent(world({ create: { ok: false, reason: "conflict" } }).deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "conflict" });
    expect(await connectAgent(world({ create: { ok: false, reason: "unauthorized" } }).deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "key_refused" });
    const w = world({ find: { ok: false, reason: "unavailable" } });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "phonic_unavailable" });
    expect(ops(w)).toEqual(["find"]);
    expect(fns(w)).not.toContain(SERVICE_RPC.agentConnect);
  });

  it("no key: nothing is called, not even the lease; a bad number is refused first", async () => {
    const w = world({ key: false });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "no_key" });
    expect(w.calls).toEqual([]);
    expect(w.rpcs).toEqual([]);
    expect(await connectAgent(world().deps, TENANT, "5125550177")).toEqual({ ok: false, reason: "invalid_number" });
  });

  it("another admin holds the lease: in_progress, nothing is called", async () => {
    const w = world({ lease: null });
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "in_progress" });
    expect(w.calls).toEqual([]);
    expect(fns(w)).toEqual([SERVICE_RPC.jobLeaseAcquire]);
  });

  it("an active agent is never replaced: only its number moves, no secret is minted or sent", async () => {
    const w = world({ row: { id: ROW_ID, status: "active", providerAgentId: "agent_phonic_live", providerProject: PROJECT_ID } });
    const out = await connectAgent(w.deps, TENANT, NUMBER);
    expect(out.ok).toBe(true);
    expect(ops(w)).toEqual(["update"]);
    expect(body(w, "update")).toEqual({ phone_number: "custom", custom_phone_numbers: [NUMBER] });
    expect(connectArgs(w)).toMatchObject({ p_agent_id: ROW_ID, p_provider_agent_id: "agent_phonic_live", p_provider_project: PROJECT_ID, p_secret_hash: null });
  });

  it("a disabled row is refused; a database that cannot be read fails closed", async () => {
    expect(await connectAgent(world({ row: { id: ROW_ID, status: "disabled", providerAgentId: "a", providerProject: "p" } }).deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "not_connectable" });
    const w = world();
    w.deps.loadAgent = async () => {
      throw new Error("db down");
    };
    expect(await connectAgent(w.deps, TENANT, NUMBER)).toEqual({ ok: false, reason: "failed" });
    expect(fns(w).at(-1)).toBe(SERVICE_RPC.jobLeaseRelease);
  });
});

describe("Phonic client: createAgent and findAgent (fetch seam)", () => {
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
    expect(await make([201], seen, { id: "agent_1", name: "x" }).createAgent("main", { slug: "x" })).toEqual({ ok: true, data: { id: "agent_1" } });
    expect(seen[0]).toEqual({ url: "https://api.phonic.ai/v1/agents?project=main", method: "POST", body: { slug: "x" } });
    expect(await make([400], []).createAgent("main", {})).toEqual({ ok: false, reason: "invalid_request" });
    expect(await make([409], []).createAgent("main", {})).toEqual({ ok: false, reason: "conflict" });
    expect(await make([201], [], { name: "no id" }).createAgent("main", {})).toEqual({ ok: false, reason: "invalid_response" });
  });

  it("findAgent is GET /agents/{slug} and reads the project id (an object or a bare id); 404 is not_found", async () => {
    const seen: Seen[] = [];
    expect(await make([200], seen, { agent: { id: "a1", project: { id: "proj_1", name: "main" } } }).findAgent("main", "oiee-t")).toEqual({ ok: true, data: { id: "a1", projectId: "proj_1" } });
    expect(seen[0]).toMatchObject({ url: "https://api.phonic.ai/v1/agents/oiee-t?project=main", method: "GET" });
    expect(await make([200], [], { agent: { id: "a1", project: "proj_2" } }).findAgent("main", "a1")).toEqual({ ok: true, data: { id: "a1", projectId: "proj_2" } });
    expect(await make([404], []).findAgent("main", "x")).toEqual({ ok: false, reason: "not_found" });
    expect(await make([200], [], { agent: { id: "a1" } }).findAgent("main", "a1")).toEqual({ ok: false, reason: "invalid_response" });
  });
});
