import { describe, expect, it, vi } from "vitest";
import { createPhonicClient, type PhonicWriter } from "@/integrations/phonic/client";
import { allToolDefinitions, compileAgent, currentFixedLinesSha256, type CompileInput } from "@/modules/receptionist/compile";
import { publishRelease, type PublishDeps, type StoredRelease } from "@/modules/receptionist/releases";
import { TRANSFER_TOOL_NAME } from "@/modules/receptionist/transfer";
import { KnowledgeContentSchema, SERVICE_RPC } from "@/modules/receptionist/types";

const TENANT = "00000000-0000-4000-8000-000000000001";
const AGENT = "00000000-0000-4000-8000-000000000002";
const REL = "00000000-0000-4000-8000-000000000004";
const BASE = "https://app.example.test";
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
const storedConfig = (input = compileInput("Example Plumbing")) => {
  const c = compileAgent(input);
  return { agent: c.agent, tools: c.tools };
};

type Call = { op: string; arg?: unknown };
function world(opts: { status?: string; config?: unknown; sha?: string; credential?: boolean; lease?: unknown; failAt?: string; readBack?: Partial<{ system_prompt: string; welcome_message: string; tools: string[]; toolSecretSet: boolean | null }>; markError?: boolean } = {}) {
  const calls: Call[] = [];
  const creds: unknown[] = [];
  const rpcs: { fn: string; args: Record<string, unknown> }[] = [];
  const config = (opts.config ?? storedConfig()) as { agent: { system_prompt: string; welcome_message: string; tools: string[] } };
  const rel: StoredRelease = {
    id: REL,
    tenantId: TENANT,
    agentId: AGENT,
    status: opts.status ?? "approved",
    config,
    fixedLinesSha256: opts.sha ?? currentFixedLinesSha256(),
    providerAgentId: "agent_phonic_1",
    providerProject: "main",
  };
  const phonic: PhonicWriter = {
    async upsertTool(project, tool) {
      calls.push({ op: `tool:${tool.name}`, arg: { project, tool } });
      return opts.failAt === `tool:${tool.name}` ? { ok: false, reason: "invalid_request" } : { ok: true, data: null };
    },
    async updateAgent(project, id, body) {
      calls.push({ op: "agent", arg: { project, id, body } });
      return opts.failAt === "agent" ? { ok: false, reason: "conflict" } : { ok: true, data: null };
    },
    async getAgent() {
      calls.push({ op: "get" });
      if (opts.failAt === "get") return { ok: false, reason: "unavailable" };
      return {
        ok: true,
        data: { system_prompt: config.agent.system_prompt, welcome_message: config.agent.welcome_message, tools: config.agent.tools, toolSecretSet: true, ...opts.readBack },
      };
    },
  };
  const deps: PublishDeps = {
    service: {
      async rpc(fn, args) {
        rpcs.push({ fn, args });
        if (fn === SERVICE_RPC.jobLeaseAcquire) return { data: opts.lease === undefined ? TOKEN : opts.lease, error: null };
        if (fn === SERVICE_RPC.agentReleaseMarkPublished) return opts.markError ? { data: null, error: { message: "x" } } : { data: 3, error: null };
        return { data: true, error: null };
      },
    },
    phonic,
    load: async () => rel,
    toolsBaseUrl: BASE,
    hasToolCredential: async (t, a) => {
      creds.push({ t, a });
      return opts.credential ?? true;
    },
  };
  return { deps, calls, rpcs, rel, creds };
}
const ops = (w: { calls: Call[] }) => w.calls.map((c) => c.op);
const failedReason = (w: { rpcs: { fn: string; args: Record<string, unknown> }[] }) =>
  w.rpcs.filter((r) => r.fn === SERVICE_RPC.agentReleasePublishFailed).map((r) => r.args.p_reason);

describe("publishRelease", () => {
  it("pushes every tool first, then the agent from the stored config, reads it back, then marks published", async () => {
    const w = world();
    const out = await publishRelease(w.deps, TENANT, REL);
    expect(out).toEqual({ ok: true, value: { version: 3 } });
    const stored = w.rel.config as { tools: { name: string }[] };
    expect(ops(w)).toEqual([...stored.tools.map((t) => `tool:${t.name}`), "agent", "get"]);
    const agent = w.calls.find((c) => c.op === "agent")!.arg as { project: string; id: string; body: Record<string, unknown> };
    expect(agent.id).toBe("agent_phonic_1");
    expect(agent.body.system_prompt).toBe((w.rel.config as { agent: { system_prompt: string } }).agent.system_prompt);
    // Publishing never touches the tool secret: PATCH is partial, so template_variables is left out entirely.
    expect(agent.body).toEqual((w.rel.config as { agent: unknown }).agent);
    expect(Object.keys(agent.body)).not.toContain("template_variables");
    const fns = w.rpcs.map((r) => r.fn);
    expect(fns).toEqual([SERVICE_RPC.jobLeaseAcquire, SERVICE_RPC.agentReleaseMarkPublished, SERVICE_RPC.jobLeaseRelease]);
    expect(w.rpcs[1]!.args).toEqual({ p_tenant_id: TENANT, p_release_id: REL, p_lease: TOKEN });
  });

  it("the credential gate comes first: no live tool credential means one plain refusal, no lease, no call, nothing written", async () => {
    const w = world({ credential: false });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "not_connected" });
    expect(w.creds).toEqual([{ t: TENANT, a: AGENT }]);
    expect(w.calls).toEqual([]);
    expect(w.rpcs).toEqual([]);
  });

  it("a tool that fails to push stops the push: no agent call, not published, the failure is recorded, the lease is released", async () => {
    const w = world({ failAt: "tool:lead" });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "push_failed" });
    expect(ops(w)).not.toContain("agent");
    expect(w.rpcs.map((r) => r.fn)).not.toContain(SERVICE_RPC.agentReleaseMarkPublished);
    expect(failedReason(w)).toEqual(["push_failed"]);
    expect(w.rpcs.at(-1)!.fn).toBe(SERVICE_RPC.jobLeaseRelease);
  });

  it("a failed agent update or read-back is a failure, never published", async () => {
    for (const failAt of ["agent", "get"]) {
      const w = world({ failAt });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "push_failed" });
      expect(w.rpcs.map((r) => r.fn)).not.toContain(SERVICE_RPC.agentReleaseMarkPublished);
    }
  });

  it("a read-back that differs in prompt, welcome message or tool names is a mismatch, never published", async () => {
    for (const readBack of [{ system_prompt: "other" }, { welcome_message: "Hello" }, { tools: ["knowledge"] }, { toolSecretSet: false }]) {
      const w = world({ readBack });
      expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "mismatch" });
      expect(w.rpcs.map((r) => r.fn)).not.toContain(SERVICE_RPC.agentReleaseMarkPublished);
      expect(failedReason(w)).toEqual(["mismatch"]);
    }
  });

  it("a read-back that has no template_variables at all is not a failure", async () => {
    const w = world({ readBack: { toolSecretSet: null } });
    expect((await publishRelease(w.deps, TENANT, REL)).ok).toBe(true);
  });

  it("a crash between the push and the database mark converges: the retry pushes the same bytes and marks", async () => {
    const crashed = world({ markError: true });
    expect(await publishRelease(crashed.deps, TENANT, REL)).toEqual({ ok: false, reason: "mark_failed" });
    const retry = world();
    expect(await publishRelease(retry.deps, TENANT, REL)).toEqual({ ok: true, value: { version: 3 } });
    expect(crashed.calls).toEqual(retry.calls);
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

  it("another publisher holding the lease: nothing is pushed", async () => {
    const w = world({ lease: null });
    expect(await publishRelease(w.deps, TENANT, REL)).toEqual({ ok: false, reason: "publish_in_progress" });
    expect(w.calls).toEqual([]);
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
    expect(w.calls).toEqual([]);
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

  it("the compiled tool definitions are identical for two different businesses (Phonic shares tool names across the organisation)", () => {
    const a = compileAgent(compileInput("Alpha Plumbing", "Yes, free."));
    const b = compileAgent(compileInput("Bravo Roofing & Sons", "Only on weekdays."));
    expect(a.tools).toEqual(b.tools);
    expect(a.tools).toEqual(allToolDefinitions(BASE).filter((t) => a.agent.tools.includes(t.name)));
    expect(JSON.stringify(a.tools)).not.toMatch(/Alpha|Bravo|tenant/i);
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

  it("upsertTool creates with POST /tools and the project", async () => {
    const seen: Seen[] = [];
    expect(await make([201], seen).upsertTool("main", { name: "lead", type: "custom_webhook" })).toEqual({ ok: true, data: null });
    expect(seen).toEqual([{ url: "https://api.phonic.ai/v1/tools?project=main", method: "POST", body: { name: "lead", type: "custom_webhook" }, auth: "Bearer pk_test_not_real" }]);
  });

  it("upsertTool on 409 updates with PATCH /tools/{name}", async () => {
    const seen: Seen[] = [];
    expect((await make([409, 200], seen).upsertTool("main", { name: "lead" })).ok).toBe(true);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["POST https://api.phonic.ai/v1/tools?project=main", "PATCH https://api.phonic.ai/v1/tools/lead?project=main"]);
  });

  it("maps 400 to invalid_request and 409 on an agent to conflict, and says nothing else", async () => {
    const seen: Seen[] = [];
    expect(await make([400], seen).upsertTool("main", { name: "lead" })).toEqual({ ok: false, reason: "invalid_request" });
    expect(await make([409], seen).updateAgent("main", "agent_1", { system_prompt: "x" })).toEqual({ ok: false, reason: "conflict" });
    expect(await make([401], seen).updateAgent("main", "agent_1", {})).toEqual({ ok: false, reason: "unauthorized" });
    expect(await make([500], seen).getAgent("main", "agent_1")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("updateAgent is PATCH /agents/{id}; getAgent reads the three fields", async () => {
    const seen: Seen[] = [];
    await make([200], seen).updateAgent("proj x", "agent 1", { welcome_message: "hi" });
    expect(seen[0]).toMatchObject({ method: "PATCH", url: "https://api.phonic.ai/v1/agents/agent%201?project=proj+x", body: { welcome_message: "hi" } });
    const got = await make([200], [], { agent: { system_prompt: "p", welcome_message: "w", tools: ["a"], extra: 1 } }).getAgent("main", "a1");
    expect(got).toEqual({ ok: true, data: { system_prompt: "p", welcome_message: "w", tools: ["a"], toolSecretSet: null } });
    expect(await make([200], [], { nope: 1 }).getAgent("main", "a1")).toEqual({ ok: false, reason: "invalid_response" });
  });

  it("getAgent says only whether tool_secret is among the template variables, never its value", async () => {
    const withSecret = await make([200], [], { agent: { tools: [], template_variables: { tool_secret: { default_value: "s3cr3t-value" }, other: { default_value: "x" } } } }).getAgent("main", "a1");
    expect(withSecret).toMatchObject({ ok: true, data: { toolSecretSet: true } });
    expect(JSON.stringify(withSecret)).not.toContain("s3cr3t-value");
    expect(await make([200], [], { agent: { tools: [], template_variables: { other: { default_value: "x" } } } }).getAgent("main", "a1")).toMatchObject({ data: { toolSecretSet: false } });
    expect(await make([200], [], { agent: { tools: [], template_variables: {} } }).getAgent("main", "a1")).toMatchObject({ data: { toolSecretSet: false } });
    expect(await make([200], [], { agent: { tools: [] } }).getAgent("main", "a1")).toMatchObject({ data: { toolSecretSet: null } });
  });

  it("never logs a body, a key or a header", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    await make([400], []).updateAgent("main", "a", { template_variables: { tool_secret: { default_value: "s3cr3t" } } });
    for (const s of spies) {
      expect(s).not.toHaveBeenCalled();
      s.mockRestore();
    }
  });

  it("without a key it does not call", async () => {
    const f = vi.fn();
    const c = createPhonicClient({ apiKey: "", fetch: f as unknown as typeof fetch });
    // an empty key is "not configured" through the same path as a missing one
    expect(await c.getAgent("main", "a")).toEqual({ ok: false, reason: "not_configured" });
    expect(f).not.toHaveBeenCalled();
  });
});
