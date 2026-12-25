import { describe, expect, it, vi } from "vitest";
import { createPhonicClient, type PhonicResult, type PhonicWriter } from "@/integrations/phonic/client";
import { allToolDefinitions, compileAgent, currentFixedLinesSha256, type CompileInput } from "@/modules/receptionist/compile";
import { compileForAgent, publishRelease, type PublishDeps, type StoredRelease } from "@/modules/receptionist/releases";
import { providerToolName } from "@/modules/receptionist/tool-names";
import { TRANSFER_TOOL_NAME, transferToolConfig } from "@/modules/receptionist/transfer";
import { KnowledgeContentSchema, SERVICE_RPC } from "@/modules/receptionist/types";

const TENANT = "00000000-0000-4000-8000-000000000001";
const AGENT = "00000000-0000-4000-8000-000000000002";
const REL = "00000000-0000-4000-8000-000000000004";
const BASE = "https://app.example.test";
const ACTOR = "00000000-0000-4000-8000-0000000000bb";
const TOKEN = "00000000-0000-4000-8000-0000000000aa";

const compileInput = (name: string, faq = "Yes."): CompileInput => ({
  tenant: { name, timezone: "America/Chicago" },
  knowledge: KnowledgeContentSchema.parse({
    companyName: name,
    greeting: `Thanks for calling ${name}.`,
    recordingNotice: null,
    about: "",
    services: [],
    serviceArea: { summary: "", zips: [] },
    faqs: [{ id: "free", question: "Free estimates?", answer: faq }],
    policies: [],
    emergency: { script: "", escalateTo: "callback" },
    neverSay: [],
  }),
  publishedAt: "2026-12-05T12:00:00Z",
  translations: [],
  tools: { baseUrl: BASE },
  spanishEvalPassed: false,
});
/** What a release stores: this agent's provider tool names, no header, no secret. */
const storedConfig = (input = compileInput("Example Plumbing")) => {
  const { agent, tools } = compileForAgent(input, AGENT);
  return { agent, tools };
};
const pn = (tool: string) => providerToolName(tool, AGENT);
/** A release made while emergencies were set to transfer and `phone` was the active number. */
const liveConfig = (phone: string) => {
  const c = compileInput("Example Plumbing");
  return storedConfig({ ...c, knowledge: { ...c.knowledge, emergency: { script: "", escalateTo: "transfer" } }, transfer: { destination: phone, ourNumbers: [], tenantPublicNumbers: [] } });
};
const N1 = "+15550100111";
const N2 = "+15550100222";

type Call = { op: string; arg?: unknown };
type Opts = {
  status?: string;
  config?: unknown;
  sha?: string;
  credential?: boolean;
  lease?: unknown;
  /** One of: getAgent1, tool:<name> (a write), agent (the PATCH), getAgent2 (the read-back), gettool:<name>. */
  failAt?: string;
  failReason?: "invalid_request" | "conflict" | "unavailable";
  /** Tools as Phonic holds them, by provider name, over the default: every stored tool exactly as stored, with the header connect wrote. */
  existing?: Record<string, Record<string, unknown>>;
  /** Provider names of tools Phonic does not have (the connection is broken). */
  missing?: string[];
  readBack?: Partial<{ boosted_keywords: string[]; system_prompt: string; welcome_message: string; tools: string[]; generateWelcomeMessage: boolean | null }>;
  markError?: boolean;
  beginError?: boolean;
  /** The business's active transfer number now (what the deps read); null: none or not usable. */
  transferTo?: string | null;
  /** Q104: false for a suspended or lapsed business. */
  inService?: boolean;
};
const PROJECT_NAME = "main";
function world(opts: Opts = {}) {
  const calls: Call[] = [];
  const creds: unknown[] = [];
  const rpcs: { fn: string; args: Record<string, unknown> }[] = [];
  const config = (opts.config ?? storedConfig()) as { agent: { system_prompt: string; welcome_message: string; tools: string[] }; tools?: unknown };
  const rel: StoredRelease = {
    id: REL,
    tenantId: TENANT,
    agentId: AGENT,
    status: opts.status ?? "approved",
    config,
    fixedLinesSha256: opts.sha ?? currentFixedLinesSha256(),
    providerAgentId: "agent_phonic_1",
  };
  const held: Record<string, Record<string, unknown>> = {
    ...Object.fromEntries((Array.isArray(config.tools) ? (config.tools as { name: string }[]) : []).map((t) => [t.name, { ...t, endpoint_headers: { Authorization: "Bearer connect-wrote-this" } }])),
    ...opts.existing,
  };
  for (const name of opts.missing ?? []) delete held[name];
  const bad = (at: string): PhonicResult<null> | null => (opts.failAt === at ? { ok: false, reason: opts.failReason ?? "invalid_request" } : null);
  let reads = 0;
  const phonic: PhonicWriter = {
    async getTool(name, project) {
      calls.push({ op: `gettool:${name}`, arg: { project } });
      const failed = bad(`gettool:${name}`);
      if (failed) return failed as never;
      // Phonic answers 404 for a tool that is in another project.
      const found = project === PROJECT_NAME ? held[name] : undefined;
      return found ? { ok: true, data: { id: `tool_id_${name}`, fields: found } } : { ok: false, reason: "not_found" };
    },
    async createTool(project, tool) {
      calls.push({ op: `create:${tool.name}`, arg: { project, tool } });
      return bad(`tool:${tool.name}`) ?? { ok: true, data: null };
    },
    async updateTool(id, tool) {
      calls.push({ op: `update:${id}`, arg: { tool } });
      return bad(`tool:${tool.name as string}`) ?? { ok: true, data: null };
    },
    async updateAgent(id, body) {
      calls.push({ op: "agent", arg: { id, body } });
      return bad("agent") ?? { ok: true, data: null };
    },
    async createAgent() {
      return { ok: false, reason: "unavailable" };
    },
    async getAgent(id) {
      reads += 1;
      calls.push({ op: reads === 1 ? "getAgent1" : "getAgent2", arg: { id } });
      const failed = bad(reads === 1 ? "getAgent1" : "getAgent2");
      if (failed) return failed as never;
      return {
        ok: true,
        data: {
          id: "agent_phonic_1",
          projectId: "proj_id_1",
          project: PROJECT_NAME,
          generateWelcomeMessage: false,
          system_prompt: config.agent.system_prompt,
          welcome_message: config.agent.welcome_message,
          tools: config.agent.tools,
          boosted_keywords: (config.agent as { boosted_keywords?: string[] }).boosted_keywords ?? [],
          ...opts.readBack,
        },
      };
    },
  };
  const deps: PublishDeps = {
    service: {
      async rpc(fn, args) {
        rpcs.push({ fn, args });
        calls.push({ op: `rpc:${fn}` });
        if (fn === SERVICE_RPC.jobLeaseAcquire) return { data: opts.lease === undefined ? TOKEN : opts.lease, error: null };
        if (fn === SERVICE_RPC.agentReleasePublishBegin && opts.beginError) return { data: null, error: { message: "x" } };
        if (fn === SERVICE_RPC.agentReleaseMarkPublished) return opts.markError ? { data: null, error: { message: "x" } } : { data: 3, error: null };
        return { data: true, error: null };
      },
    },
    phonic,
    load: async () => rel,
    toolsBaseUrl: BASE,
    transferDestination: async () => opts.transferTo ?? null,
    hasToolCredential: async (t, a) => {
      creds.push({ t, a });
      return opts.credential ?? true;
    },
    inService: async () => opts.inService ?? true,
  };
  return { deps, calls, rpcs, rel, creds };
}
/** Phonic calls only (the rpc markers are filtered out), in order. */
const ops = (w: { calls: Call[] }) => w.calls.map((c) => c.op).filter((o) => !o.startsWith("rpc:"));
const all = (w: { calls: Call[] }) => w.calls.map((c) => c.op);
const failedReason = (w: { rpcs: { fn: string; args: Record<string, unknown> }[] }) =>
  w.rpcs.filter((r) => r.fn === SERVICE_RPC.agentReleasePublishFailed).map((r) => r.args.p_reason);
const fns = (w: { rpcs: { fn: string }[] }) => w.rpcs.map((r) => r.fn);
const toolNames = (w: { rel: StoredRelease }) => (w.rel.config as { tools: { name: string }[] }).tools.map((t) => t.name);
const sameFieldsAsOurs = (w: { rel: StoredRelease }, name: string) => (w.rel.config as { tools: Record<string, unknown>[] }).tools.find((t) => t.name === name)!;

describe("publishRelease", () => {
  it("a suspended or lapsed business is refused before anything is read from or written to Phonic (Q104)", async () => {
    const w = world({ inService: false });
    expect(await publishRelease(w.deps, TENANT, REL, ACTOR)).toEqual({ ok: false, reason: "not_in_service" });
    expect(ops(w)).toEqual([]);
    expect(fns(w)).toContain(SERVICE_RPC.jobLeaseRelease);
  });

  it("the service hold's restore sends the published release with older fixed lines, and nothing but the published one (Q104)", async () => {
    const sha = "0".repeat(64);
    expect(await publishRelease(world({ status: "published", sha }).deps, TENANT, REL, null, "restore")).toEqual({ ok: true, value: { version: 3 } });
    // The owner's roll back keeps the guard.
    expect(await publishRelease(world({ status: "published", sha }).deps, TENANT, REL, ACTOR, true)).toEqual({ ok: false, reason: "fixed_lines_changed" });
    for (const status of ["superseded", "approved"]) {
      const w = world({ status });
      expect(await publishRelease(w.deps, TENANT, REL, null, "restore")).toEqual({ ok: false, reason: "not_publishable" });
      expect(ops(w)).toEqual([]);
    }
    // Replaced while waiting for the lease: nothing is written.
    const w = world({ status: "published" });
    let reads = 0;
    w.deps.load = async () => ({ ...w.rel, status: (reads += 1) === 1 ? "published" : "superseded" });
    expect(await publishRelease(w.deps, TENANT, REL, null, "restore")).toEqual({ ok: false, reason: "not_publishable" });
    expect(ops(w)).toEqual([]);
  });

  it("a lease that cannot be asked for is a failed push, not someone else publishing; nothing is read or written", async () => {
    const w = world();
    const rpc = w.deps.service.rpc.bind(w.deps.service);
    w.deps.service = { rpc: (fn, args) => (fn === SERVICE_RPC.jobLeaseAcquire ? Promise.resolve({ data: null, error: { message: "down" } }) : rpc(fn, args)) };
    expect(await publishRelease(w.deps, TENANT, REL, ACTOR)).toEqual({ ok: false, reason: "push_failed" });
    expect(ops(w)).toEqual([]);
  });

  it("reads first, saves the marker, then updates nothing that already matches, pushes the agent from the stored config, reads it back, then marks published", async () => {
    const w = world();
    const out = await publishRelease(w.deps, TENANT, REL, ACTOR);
    expect(out).toEqual({ ok: true, value: { version: 3 } });
    const names = toolNames(w);
    expect(all(w)).toEqual([
      `rpc:${SERVICE_RPC.jobLeaseAcquire}`,
      "getAgent1",
      ...names.map((n) => `gettool:${n}`),
      `rpc:${SERVICE_RPC.agentReleasePublishBegin}`,
      "agent",
      "getAgent2",
      `rpc:${SERVICE_RPC.agentReleaseMarkPublished}`,
      `rpc:${SERVICE_RPC.jobLeaseRelease}`,
    ]);
    expect(names.every((n) => n.endsWith(`_${AGENT.replace(/-/g, "").slice(0, 12)}`))).toBe(true); // this business's own tools
    expect(names.some((n) => n.startsWith("decline_recording_"))).toBe(true); // Q88: it passes the foreign tool check like the rest
    const agent = w.calls.find((c) => c.op === "agent")!.arg as { id: string; body: Record<string, unknown> };
    expect(agent.id).toBe("agent_phonic_1");
    // Publishing never touches the tool secret: PATCH is partial, so template_variables is left out entirely.
    expect(agent.body).toEqual((w.rel.config as { agent: unknown }).agent);
    expect(Object.keys(agent.body)).not.toContain("template_variables");
    expect(w.rpcs.find((r) => r.fn === SERVICE_RPC.agentReleasePublishBegin)!.args).toEqual({ p_tenant_id: TENANT, p_release_id: REL, p_lease: TOKEN, p_actor: ACTOR });
    expect(w.rpcs.find((r) => r.fn === SERVICE_RPC.agentReleaseMarkPublished)!.args).toEqual({ p_tenant_id: TENANT, p_release_id: REL, p_lease: TOKEN, p_actor: ACTOR });
  });

  it("a tool that is missing in Phonic refuses the publish with one plain message and writes nothing; publish never creates a tool", async () => {
    const w = world({ missing: [pn("pricing")] });
    expect(await publishRelease(w.deps, TENANT, REL, ACTOR)).toEqual({ ok: false, reason: "tool_missing" });
    expect(ops(w).filter((o) => /^(create|update|agent)/.test(o))).toEqual([]);
    expect(fns(w)).not.toContain(SERVICE_RPC.agentReleasePublishBegin);
    expect(failedReason(w)).toEqual(["tool_missing"]);
    const all7 = world({ missing: toolNames(world()) });
    await publishRelease(all7.deps, TENANT, REL);
    expect(ops(all7).some((o) => o.startsWith("create:"))).toBe(false);
  });

  it("the credential gate comes first: no live tool credential means one plain refusal, no lease, no call, nothing written", async () => {
    const w = world({ credential: false });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "not_connected" });
    expect(w.creds).toEqual([{ t: TENANT, a: AGENT }]);
    expect(w.calls).toEqual([]);
    expect(w.rpcs).toEqual([]);
  });

  it("a tool that already matches (parameters in another order) is not written again; one that differs is updated by id, with no header in the body", async () => {
    const lead = sameFieldsAsOurs(world(), pn("lead")) as { parameters: unknown[]; description: string };
    const same = { ...lead, id: "x", project: { id: "p" }, parameters: [...lead.parameters].reverse() };
    const stale = { ...(sameFieldsAsOurs(world(), pn("callback")) as Record<string, unknown>), description: "An older description." };
    const w = world({ existing: { [pn("lead")]: same, [pn("callback")]: stale } });
    expect((await publishRelease(w.deps, TENANT, REL)).ok).toBe(true);
    const o = ops(w);
    expect(o.filter((x) => /^(create|update)/.test(x))).toEqual([`update:tool_id_${pn("callback")}`]);
    const sent = (w.calls.find((c) => c.op.startsWith("update:"))!.arg as { tool: Record<string, unknown> }).tool;
    expect(sent).not.toHaveProperty("endpoint_headers");
    expect(sent.name).toBe(pn("callback"));
  });

  it("a same-named tool that points at another origin (another environment shares the Phonic organisation) refuses the whole push before any write", async () => {
    const last = toolNames(world()).at(-1)!;
    const foreign = { ...(sameFieldsAsOurs(world(), last) as Record<string, unknown>), endpoint_url: `https://staging.example.test/api/tools/${last}` };
    const w = world({ existing: { [last]: foreign } });
    expect(await publishRelease(w.deps, TENANT, REL, ACTOR)).toEqual({ ok: false, reason: "tool_conflict" });
    expect(ops(w).filter((o) => /^(create|update|agent)/.test(o))).toEqual([]);
    expect(fns(w)).not.toContain(SERVICE_RPC.agentReleasePublishBegin);
    expect(failedReason(w)).toEqual(["tool_conflict"]);
  });

  it("a tool of another kind (no endpoint url) with our name is a conflict too", async () => {
    const w = world({ existing: { [pn("knowledge")]: { id: "k", type: "custom_context" } } });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "tool_conflict" });
    expect(ops(w).some((o) => o.startsWith("create:"))).toBe(false);
  });

  it("a same-named tool of another type is a conflict before any write: never PATCHed into ours (Q94)", async () => {
    const cases: [ReturnType<typeof storedConfig>, string, string | null][] = [
      [liveConfig(N1), pn(TRANSFER_TOOL_NAME), N1], // a webhook tool under the transfer tool's name
      [storedConfig(), pn("pricing"), null], // another type under one of our names, even at our own address
    ];
    for (const [config, name, transferTo] of cases) {
      const ours = config.tools.find((t) => t.name === name)!;
      const w = world({ config, transferTo, existing: { [name]: { ...ours, type: "custom_websocket", endpoint_url: `${BASE}/api/tools/pricing` } } });
      expect(await publishRelease(w.deps, TENANT, REL, ACTOR)).toEqual({ ok: false, reason: "tool_conflict" });
      expect(ops(w).filter((o) => o === "agent" || o.startsWith("update:") || o.startsWith("create:"))).toEqual([]);
      expect(fns(w)).not.toContain(SERVICE_RPC.agentReleasePublishBegin);
    }
  });

  it("tools are read in the project NAME the agent reports; a conflict answer on a tool write is a tool conflict, audited as push_conflict", async () => {
    const stale = { ...(sameFieldsAsOurs(world(), pn("lead")) as Record<string, unknown>), description: "An older description." };
    const w = world({ existing: { [pn("lead")]: stale }, failAt: `tool:${pn("lead")}`, failReason: "conflict" });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "tool_conflict" });
    expect(w.calls.filter((c) => c.op.startsWith("gettool:")).map((c) => (c.arg as { project: string }).project)).toEqual(toolNames(w).map(() => PROJECT_NAME));
    expect(ops(w)).not.toContain("agent");
    expect(failedReason(w)).toEqual(["push_conflict"]);
  });

  it("a resend (the owner's roll back after an unfinished publish) sends the release that is still published; without the flag a published release is refused", async () => {
    const w = world({ status: "published" });
    expect(await publishRelease(w.deps, TENANT, REL, ACTOR, true)).toEqual({ ok: true, value: { version: 3 } });
    expect(ops(w)).toContain("agent");
    const plain = world({ status: "published" });
    expect(await publishRelease(plain.deps, TENANT, REL, ACTOR)).toEqual({ ok: false, reason: "not_publishable" });
  });

  it("a tool that fails to push stops the push: no agent call, not published, the marker stays, the failure is recorded as push_<reason>, the lease is released", async () => {
    const stale = { ...(sameFieldsAsOurs(world(), pn("lead")) as Record<string, unknown>), description: "An older description." };
    const w = world({ existing: { [pn("lead")]: stale }, failAt: `tool:${pn("lead")}`, failReason: "invalid_request" });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "push_failed" });
    expect(ops(w)).not.toContain("agent");
    expect(fns(w)).toContain(SERVICE_RPC.agentReleasePublishBegin);
    expect(fns(w)).not.toContain(SERVICE_RPC.agentReleaseMarkPublished);
    expect(failedReason(w)).toEqual(["push_invalid_request"]);
    expect(w.rpcs.at(-1)!.fn).toBe(SERVICE_RPC.jobLeaseRelease);
  });

  it("reads that fail before any write change nothing and save no marker", async () => {
    for (const failAt of ["getAgent1", `gettool:${pn("lead")}`]) {
      const w = world({ failAt, failReason: "unavailable" });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "push_failed" });
      expect(fns(w)).not.toContain(SERVICE_RPC.agentReleasePublishBegin);
      expect(ops(w).some((o) => /^(create|update|agent)/.test(o))).toBe(false);
      expect(failedReason(w)).toEqual(["push_unavailable"]);
    }
  });

  it("no marker means no write: if the marker cannot be saved nothing is pushed", async () => {
    const w = world({ beginError: true });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "push_failed" });
    expect(ops(w).some((o) => /^(create|update|agent)/.test(o))).toBe(false);
  });

  it("a failed agent update, or a lost read-back after it (a crash window), is a failure with the marker left set, never published", async () => {
    for (const failAt of ["agent", "getAgent2"]) {
      const w = world({ failAt, failReason: "conflict" });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "push_failed" });
      expect(fns(w)).toContain(SERVICE_RPC.agentReleasePublishBegin);
      expect(fns(w)).not.toContain(SERVICE_RPC.agentReleaseMarkPublished);
      expect(failedReason(w)).toEqual(["push_conflict"]);
    }
  });

  it("Q175: boosted keywords are sent and read back; a release made before them still publishes, and restores with the old pricing wording", async () => {
    const w = world();
    expect(await publishRelease(w.deps, TENANT, REL)).toMatchObject({ ok: true });
    expect(w.calls.find((c) => c.op === "agent")?.arg).toMatchObject({ body: { boosted_keywords: ["Example Plumbing"] } });
    expect(await publishRelease(world({ readBack: { boosted_keywords: [] } }).deps, TENANT, REL)).toEqual({ ok: false, reason: "mismatch" });

    const old = storedConfig();
    delete (old.agent as { boosted_keywords?: string[] }).boosted_keywords;
    const pricing = old.tools.find((t) => t.name === pn("pricing")) as unknown as { parameters: { name: string; description: string }[] };
    pricing.parameters = pricing.parameters.map((p) => (p.name === "service_key" ? { ...p, description: "The service the caller asks about." } : p));
    const before = world({ config: old, status: "published", sha: "0".repeat(64), readBack: { boosted_keywords: ["left from a newer release"] } });
    expect(await publishRelease(before.deps, TENANT, REL, null, "restore")).toMatchObject({ ok: true });
    expect(before.calls.find((c) => c.op === "agent")?.arg).not.toHaveProperty("body.boosted_keywords");
  });

  it("a read-back that differs in prompt, welcome message, tool names or generated welcome is a mismatch, never published", async () => {
    for (const readBack of [{ system_prompt: "other" }, { welcome_message: "Hello" }, { tools: ["knowledge"] }, { generateWelcomeMessage: true }]) {
      const w = world({ readBack });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "mismatch" });
      expect(fns(w)).not.toContain(SERVICE_RPC.agentReleaseMarkPublished);
      expect(failedReason(w)).toEqual(["mismatch"]);
    }
  });

  it("a read-back that has no generate flag at all is not a failure", async () => {
    const w = world({ readBack: { generateWelcomeMessage: null } });
    expect((await publishRelease(w.deps, TENANT, REL)).ok).toBe(true);
  });

  it("a crash between the push and the database mark converges: the retry pushes the same bytes and marks", async () => {
    const crashed = world({ markError: true });
    expect(await publishRelease(crashed.deps, TENANT, REL)).toEqual({ ok: false, reason: "mark_failed" });
    const retry = world();
    expect(await publishRelease(retry.deps, TENANT, REL)).toEqual({ ok: true, value: { version: 3 } });
    expect(ops(crashed)).toEqual(ops(retry));
    expect(crashed.calls.filter((c) => c.op === "agent")).toEqual(retry.calls.filter((c) => c.op === "agent"));
  });

  it("rolls back: a superseded release goes out the same way; a draft, failed or published one does not", async () => {
    const back = world({ status: "superseded" });
    expect(await publishRelease(back.deps, TENANT, REL)).toEqual({ ok: true, value: { version: 3 } });
    for (const status of ["draft", "failed", "published"]) {
      const w = world({ status });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "not_publishable" });
      expect(w.calls).toEqual([]);
    }
  });

  it("refuses a release whose fixed lines are not the current ones (an old safety line is never played again)", async () => {
    const w = world({ status: "superseded", sha: "0".repeat(64) });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "fixed_lines_changed" });
    expect(w.calls).toEqual([]);
    expect(w.rpcs).toEqual([]);
  });

  it("refuses a prompt or welcome message with {{ in it (Phonic would fill it in as a template variable), sending nothing", async () => {
    const c = storedConfig();
    for (const agent of [{ ...c.agent, system_prompt: `${c.agent.system_prompt}\nSay {{system_time}}.` }, { ...c.agent, welcome_message: "Hi {{name}}" }]) {
      const w = world({ config: { agent, tools: c.tools } });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "invalid_config" });
      expect(w.calls).toEqual([]);
    }
  });

  it("another publisher holding the lease: nothing is pushed", async () => {
    const w = world({ lease: null });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "publish_in_progress" });
    expect(ops(w)).toEqual([]);
  });

  it("a release that was published by someone else while this one waited for the lease is not pushed again", async () => {
    const w = world();
    let n = 0;
    const real = w.deps.load;
    w.deps.load = async (t, r) => {
      const rel = await real(t, r);
      return rel && ++n > 1 ? { ...rel, status: "published" } : rel;
    };
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "not_publishable" });
    expect(ops(w)).toEqual([]);
    expect(w.rpcs.at(-1)!.fn).toBe(SERVICE_RPC.jobLeaseRelease);
  });

  it("not found for a release the tenant does not own", async () => {
    const w = world();
    w.deps.load = async () => null;
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("fixed lines: transfer stays off, only our own tools go out", () => {
  const withTools = (names: string[]) => {
    const c = storedConfig();
    return { agent: { ...c.agent, tools: names }, tools: c.tools };
  };
  it("a stored transfer key is ignored: neither the tool nor its name is pushed", async () => {
    const config = { ...storedConfig(), transfer: { tool: { name: TRANSFER_TOOL_NAME, type: "built_in_transfer_to_phone_number", phone_number: "+15550100123" }, rejected: null } };
    const w = world({ config });
    expect((await publishRelease(w.deps, TENANT, REL)).ok).toBe(true);
    expect(JSON.stringify(w.calls)).not.toContain(TRANSFER_TOOL_NAME);
    expect(JSON.stringify(w.calls)).not.toContain("+15550100123");
  });

  it("refuses a config whose agent lists the transfer tool, defines it, or whose prompt names it", async () => {
    const c = storedConfig();
    const configs = [
      withTools([...c.agent.tools, TRANSFER_TOOL_NAME]),
      { agent: c.agent, tools: [...c.tools, { name: TRANSFER_TOOL_NAME, type: "built_in_transfer_to_phone_number" }] },
      { agent: { ...c.agent, system_prompt: `${c.agent.system_prompt}\nUse ${TRANSFER_TOOL_NAME} to put the caller through.` }, tools: c.tools },
    ];
    for (const config of configs) {
      const w = world({ config });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "transfer_not_allowed" });
      expect(w.calls).toEqual([]);
    }
  });

  it("the compiled prompt does not promise a transfer", () => {
    expect(compileAgent(compileInput("Example Plumbing")).agent.system_prompt).not.toMatch(new RegExp(TRANSFER_TOOL_NAME));
  });

  it("refuses any other tool, a changed tool, a duplicate, or an agent list that does not match the tools", async () => {
    const c = storedConfig();
    const first = c.tools[0]!;
    const configs = [
      { agent: { ...c.agent, tools: [...c.agent.tools, "exfiltrate"] }, tools: [...c.tools, { ...first, name: "exfiltrate", endpoint_url: `${BASE}/api/tools/exfiltrate` }] },
      { agent: c.agent, tools: [{ ...first, endpoint_url: "https://elsewhere.example.test/api/tools/knowledge" }, ...c.tools.slice(1)] },
      // A plain name, a header, or another business's agent id in a tool name: not what this agent's connect wrote.
      { agent: { ...c.agent, tools: ["knowledge", ...c.agent.tools.slice(1)] }, tools: [{ ...first, name: "knowledge" }, ...c.tools.slice(1)] },
      { agent: c.agent, tools: [{ ...first, endpoint_headers: { Authorization: "Bearer x.y" } }, ...c.tools.slice(1)] },
      { agent: c.agent, tools: [{ ...first, name: providerToolName("knowledge", "ffffffff-0000-4000-8000-000000000000") }, ...c.tools.slice(1)] },
      { agent: c.agent, tools: [{ ...first, description: "Alpha Plumbing only" }, ...c.tools.slice(1)] },
      { agent: c.agent, tools: [...c.tools, first] },
      withTools(c.agent.tools.slice(1)),
      { agent: c.agent, tools: "nope" },
    ];
    for (const config of configs) {
      const w = world({ config });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "invalid_config" });
      expect(w.calls).toEqual([]);
    }
  });

  it("the compiled tool definitions are identical for two different businesses; only the provider name and the header (written by connect) differ per agent", () => {
    const a = compileAgent(compileInput("Alpha Plumbing", "Yes, free."));
    const b = compileAgent(compileInput("Bravo Roofing & Sons", "Only on weekdays."));
    expect(a.tools).toEqual(b.tools);
    expect(a.tools).toEqual(allToolDefinitions(BASE).filter((t) => a.agent.tools.includes(t.name)));
    expect(JSON.stringify(a.tools)).not.toMatch(/Alpha|Bravo|tenant/i);
    const other = compileForAgent(compileInput("Alpha Plumbing"), "ffffffff-0000-4000-8000-000000000000");
    expect(other.tools.map((t) => t.name)).not.toEqual(storedConfig().tools.map((t) => t.name));
  });
});

describe("Phonic client writes (fetch seam)", () => {
  type Seen = { url: string; method: string; body: unknown; auth: string | null };
  const make = (statuses: number[], seen: Seen[], body: unknown = {}) =>
    createPhonicClient({
      apiKey: "pk_test_not_real",
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : undefined, auth: new Headers(init.headers).get("authorization") });
        return new Response(JSON.stringify(body), { status: statuses.shift() ?? 200 });
      }) as unknown as typeof fetch,
    });

  it("createTool is POST /tools with the project name; getTool is GET /tools/{name}; updateTool is PATCH /tools/{id}", async () => {
    const seen: Seen[] = [];
    expect(await make([201], seen).createTool("main", { name: "lead", type: "custom_webhook" })).toEqual({ ok: true, data: null });
    expect(await make([200], seen, { tool: { id: "tool_1", name: "lead", endpoint_url: "https://x.test/a", extra: 1 } }).getTool("lead", "main")).toEqual({
      ok: true,
      data: { id: "tool_1", fields: { id: "tool_1", name: "lead", endpoint_url: "https://x.test/a", extra: 1 } },
    });
    expect(await make([200], seen).updateTool("tool_1", { name: "lead", type: "custom_webhook", description: "d" })).toEqual({ ok: true, data: null });
    expect(await make([404], seen).getTool("nope", "main")).toEqual({ ok: false, reason: "not_found" });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      "POST https://api.phonic.ai/v1/tools?project=main",
      "GET https://api.phonic.ai/v1/tools/lead?project=main",
      "PATCH https://api.phonic.ai/v1/tools/tool_1",
      "GET https://api.phonic.ai/v1/tools/nope?project=main",
    ]);
    // `type` is not in Phonic's update contract: the PATCH never carries it.
    expect(seen[2]!.body).toEqual({ name: "lead", description: "d" });
    expect(seen[0]!.auth).toBe("Bearer pk_test_not_real");
  });

  it("maps 400 to invalid_request, 409 to conflict (a tool name taken, an agent disabled), and says nothing else", async () => {
    const seen: Seen[] = [];
    expect(await make([400], seen).createTool("main", { name: "lead" })).toEqual({ ok: false, reason: "invalid_request" });
    expect(await make([409], seen).createTool("main", { name: "lead" })).toEqual({ ok: false, reason: "conflict" });
    expect(await make([409], seen).updateAgent("agent_1", { system_prompt: "x" })).toEqual({ ok: false, reason: "conflict" });
    expect(await make([401], seen).updateAgent("agent_1", {})).toEqual({ ok: false, reason: "unauthorized" });
    expect(await make([500], seen).getAgent("agent_1")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("updateAgent is PATCH /agents/{id} with no project; getAgent reads the project NAME (the id differs) and the fields we set", async () => {
    const seen: Seen[] = [];
    await make([200], seen).updateAgent("agent 1", { welcome_message: "hi" });
    expect(seen[0]).toMatchObject({ method: "PATCH", url: "https://api.phonic.ai/v1/agents/agent%201", body: { welcome_message: "hi" } });
    const got = await make([200], [], { agent: { id: "a1", project: { id: "proj_9f", name: "main" }, system_prompt: "p", welcome_message: "w", generate_welcome_message: false, tools: ["a"], boosted_keywords: ["k"], extra: 1 } }).getAgent("a1");
    expect(got).toEqual({ ok: true, data: { id: "a1", projectId: "proj_9f", project: "main", generateWelcomeMessage: false, system_prompt: "p", welcome_message: "w", tools: ["a"], boosted_keywords: ["k"] } });
    expect(await make([200], [], { nope: 1 }).getAgent("a1")).toEqual({ ok: false, reason: "invalid_response" });
  });

  it("never logs a body, a key or a header", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    await make([400], []).updateAgent("a", { template_variables: { tool_secret: { default_value: "s3cr3t" } } });
    for (const s of spies) {
      expect(s).not.toHaveBeenCalled();
      s.mockRestore();
    }
  });

  it("without a key it does not call", async () => {
    const f = vi.fn();
    const c = createPhonicClient({ apiKey: "", fetch: f as unknown as typeof fetch });
    // an empty key is "not configured" through the same path as a missing one
    expect(await c.getAgent("a")).toEqual({ ok: false, reason: "not_configured" });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("Q154: the two speech flags reach Phonic on create and on update", () => {
  const FLAGS = ["require_speech_before_tool_call", "uninterruptible"] as const;
  const stored = () => storedConfig().tools as unknown as Record<string, unknown>[];
  const updates = (w: ReturnType<typeof world>) => w.calls.filter((c) => c.op.startsWith("update:")).map((c) => (c.arg as { tool: Record<string, unknown> }).tool);

  it("a publish writes again every tool Phonic holds without the flags", async () => {
    const existing = Object.fromEntries(stored().map((t) => [t.name as string, Object.fromEntries(Object.entries(t).filter(([k]) => !(FLAGS as readonly string[]).includes(k)))]));
    const w = world({ existing });
    expect((await publishRelease(w.deps, TENANT, REL)).ok).toBe(true);
    expect(updates(w)).toEqual(stored());
    for (const t of updates(w)) for (const f of FLAGS) expect(typeof t[f], `${t.name as string}.${f}`).toBe("boolean");
  });

  it.each(FLAGS)("a publish writes the one tool whose %s differs", async (flag) => {
    const lead = stored().find((t) => t.name === pn("lead"))!;
    const w = world({ existing: { [pn("lead")]: { ...lead, [flag]: !lead[flag] } } });
    expect((await publishRelease(w.deps, TENANT, REL)).ok).toBe(true);
    expect(updates(w)).toEqual([lead]);
  });

  it("the client sends both flags in the create body and in the update body", async () => {
    const bodies: Record<string, unknown>[] = [];
    const client = createPhonicClient({ apiKey: "k", fetch: (async (_url: string, init?: RequestInit) => (bodies.push(JSON.parse(String(init?.body))), Response.json({}))) as unknown as typeof fetch });
    const emergency = allToolDefinitions(BASE).find((t) => t.name === "emergency")!;
    await client.createTool("main", { ...emergency });
    await client.updateTool("tool_1", { ...emergency });
    expect(bodies).toHaveLength(2);
    for (const body of bodies) expect(body).toMatchObject({ require_speech_before_tool_call: false, uninterruptible: true });
  });
});

describe("P60 live transfer", () => {
  const TN = providerToolName(TRANSFER_TOOL_NAME, AGENT);
  const stored = (w: { rel: StoredRelease }) => (w.rel.config as { tools: Record<string, unknown>[]; agent: { tools: string[]; system_prompt: string } });
  const refused = async (config: unknown, transferTo: string | null, reason: string) => {
    const w = world({ config, transferTo });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason });
    expect(w.calls).toEqual([]); // before the lease, before any Phonic call
  };

  it("pushes the built-in tool: created in the agent's project after the marker, then listed on the agent, with no endpoint or secret", async () => {
    const w = world({ config: liveConfig(N1), transferTo: N1, missing: [TN] });
    expect(await publishRelease(w.deps, TENANT, REL, ACTOR)).toEqual({ ok: true, value: { version: 3 } });
    const order = all(w);
    expect(order.indexOf(`create:${TN}`)).toBeGreaterThan(order.indexOf(`rpc:${SERVICE_RPC.agentReleasePublishBegin}`));
    expect(order.indexOf(`create:${TN}`)).toBeLessThan(order.indexOf("agent"));
    const made = w.calls.find((c) => c.op === `create:${TN}`)!.arg as { project: string; tool: Record<string, unknown> };
    expect(made.project).toBe(PROJECT_NAME);
    expect(made.tool).toEqual({ ...transferToolConfig(N1), name: TN });
    expect(JSON.stringify(made.tool)).not.toMatch(/endpoint|header|secret/);
    expect((w.calls.find((c) => c.op === "agent")!.arg as { body: { tools: string[] } }).body.tools).toContain(TN);
  });

  it("writes nothing for a transfer tool Phonic already holds exactly, and updates it by id when its number differs", async () => {
    const same = world({ config: liveConfig(N1), transferTo: N1 });
    expect((await publishRelease(same.deps, TENANT, REL)).ok).toBe(true);
    expect(ops(same).filter((o) => /^(create|update)/.test(o))).toEqual([]);
    const old = world({ config: liveConfig(N1), transferTo: N1, existing: { [TN]: { ...sameFieldsAsOurs({ rel: { config: liveConfig(N1) } as StoredRelease }, TN), phone_number: N2 } } });
    expect((await publishRelease(old.deps, TENANT, REL)).ok).toBe(true);
    expect(ops(old).filter((o) => /^(create|update)/.test(o))).toEqual([`update:tool_id_${TN}`]);
    expect((old.calls.find((c) => c.op === `update:tool_id_${TN}`)!.arg as { tool: { phone_number: string } }).tool.phone_number).toBe(N1);
  });

  it("a custom tool is still never created, even when the transfer tool is", async () => {
    const w = world({ config: liveConfig(N1), transferTo: N1, missing: [TN, pn("pricing")] });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "tool_missing" });
    expect(ops(w).some((o) => o.startsWith("create:"))).toBe(false);
  });

  it("refuses a roll back to a release whose number is not the active one now, or when there is no active number, before any call", async () => {
    await refused(liveConfig(N1), N2, "transfer_changed");
    await refused(liveConfig(N1), null, "transfer_changed");
  });

  it("refuses a tampered transfer tool: extra fields, another description, a missing flag, a malformed number", async () => {
    const good = liveConfig(N1);
    const tamper = (edit: (t: Record<string, unknown>) => Record<string, unknown>) => ({ ...good, tools: good.tools.map((t) => (t.name === TN ? edit({ ...t }) : t)) });
    await refused(tamper((t) => ({ ...t, dtmf: "1" })), N1, "transfer_not_allowed");
    await refused(tamper((t) => ({ ...t, sip: { uri: "sip:x@example.test" } })), N1, "transfer_not_allowed");
    await refused(tamper((t) => ({ ...t, on_transfer_no_answer: "keep_retrying" })), N1, "transfer_not_allowed");
    await refused(tamper((t) => ({ ...t, description: "Transfer everything." })), N1, "transfer_not_allowed");
    await refused(tamper((t) => ({ ...t, phone_number: null })), N1, "transfer_not_allowed");
    await refused(tamper((t) => ({ ...t, phone_number: "0123" })), N1, "transfer_not_allowed");
    // Another well-formed number is the old-number case: refused with the changed reason.
    await refused(tamper((t) => ({ ...t, phone_number: N2 })), N1, "transfer_changed");
  });

  it("refuses a transfer tool the agent does not list, an agent that lists it without the tool, and a prompt that names it without the tool", async () => {
    const good = liveConfig(N1);
    await refused({ agent: { ...good.agent, tools: good.agent.tools.filter((n) => n !== TN) }, tools: good.tools }, N1, "transfer_not_allowed");
    await refused({ agent: good.agent, tools: good.tools.filter((t) => t.name !== TN) }, N1, "transfer_not_allowed"); // its prompt names the tool
    const plain = storedConfig();
    for (const name of [TN, TRANSFER_TOOL_NAME]) {
      await refused({ agent: { ...plain.agent, system_prompt: `${plain.agent.system_prompt}\nUse ${name} to put the caller through.` }, tools: plain.tools }, N1, "transfer_not_allowed");
    }
  });

  it("a release without the tool publishes while a number is active (turning transfer off is allowed), and a transfer key is still ignored", async () => {
    const w = world({ transferTo: N1 });
    expect((await publishRelease(w.deps, TENANT, REL)).ok).toBe(true);
    expect(JSON.stringify(w.calls)).not.toContain(TN);
    expect(stored(w).tools.some((t) => t.name === TN)).toBe(false);
  });
});
