import { describe, expect, it } from "vitest";
import { compileAgent, currentFixedLinesSha256, type CompileInput } from "@/modules/receptionist/compile";
import { approveRelease, compileForAgent, createRelease, rollbackGuard, type ReleaseDb } from "@/modules/receptionist/releases";
import { KnowledgeContentSchema, RPC, SERVICE_RPC } from "@/modules/receptionist/types";

const TENANT = "00000000-0000-4000-8000-000000000001";
const AGENT = "00000000-0000-4000-8000-000000000002";
const KV = "00000000-0000-4000-8000-000000000003";
const REL = "00000000-0000-4000-8000-000000000004";

const compile: CompileInput = {
  tenant: { name: "Example Plumbing", timezone: "America/Chicago" },
  knowledge: KnowledgeContentSchema.parse({
    companyName: "Example Plumbing",
    greeting: "Thanks for calling.",
    recordingNotice: null,
    about: "",
    services: [],
    serviceArea: { summary: "", zips: [] },
    faqs: [],
    policies: [],
    emergency: { script: "", escalateTo: "callback" },
    neverSay: [],
  }),
  publishedAt: "2026-12-05T12:00:00Z",
  translations: [],
  tools: { baseUrl: "https://app.example.test" },
  spanishEvalPassed: false,
};

function fakeDb(result: { data: unknown; error: { message: string } | null }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const db: ReleaseDb = {
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      return result;
    },
  };
  return { db, calls };
}

describe("releases", () => {
  it("createRelease stores fixed_lines_sha256, fixed_lines snapshot and spanish_coverage", async () => {
    const { db, calls } = fakeDb({ data: REL, error: null });
    const out = await createRelease(
      { service: db },
      { tenantId: TENANT, agentId: AGENT, knowledgeVersionId: KV, compile },
    );
    expect(out).toEqual({ ok: true, value: { id: REL, spanish: false } });
    expect(calls).toHaveLength(1);
    const compiled = compileAgent(compile);
    const stored = compileForAgent(compile, AGENT); // the release stores this agent's provider tool names (P51)
    expect(calls[0]?.fn).toBe(SERVICE_RPC.agentReleaseCreate);
    expect(calls[0]?.args).toEqual({
      p_tenant_id: TENANT,
      p_agent_id: AGENT,
      p_knowledge_version_id: KV,
      p_config: { agent: stored.agent, tools: stored.tools },
      p_fixed_lines_sha256: currentFixedLinesSha256(),
      p_fixed_lines: compiled.fixedLines,
      p_spanish_coverage: compiled.spanishCoverage,
      p_additional_languages: [],
    });
  });

  it("createRelease stores a live transfer as one of the tools under this agent's provider name, with no separate transfer key", async () => {
    const live: CompileInput = {
      ...compile,
      knowledge: { ...compile.knowledge, emergency: { script: "", escalateTo: "transfer" } },
      transfer: { destination: "+15550100123", ourNumbers: [], tenantPublicNumbers: [] },
    };
    const { db, calls } = fakeDb({ data: REL, error: null });
    expect((await createRelease({ service: db }, { tenantId: TENANT, agentId: AGENT, knowledgeVersionId: KV, compile: live })).ok).toBe(true);
    const config = calls[0]?.args.p_config as { agent: { tools: string[] }; tools: { name: string; phone_number?: string }[] };
    expect(Object.keys(config).sort()).toEqual(["agent", "tools"]);
    expect(config.tools.at(-1)).toMatchObject({ name: "transfer_to_team_000000000000", phone_number: "+15550100123" });
    expect(config.agent.tools.at(-1)).toBe("transfer_to_team_000000000000");
    // A destination that is one of our numbers stores nothing about transfer at all.
    const ours = fakeDb({ data: REL, error: null });
    await createRelease({ service: ours.db }, { tenantId: TENANT, agentId: AGENT, knowledgeVersionId: KV, compile: { ...live, transfer: { destination: "+15550100123", ourNumbers: ["+15550100123"], tenantPublicNumbers: [] } } });
    expect(JSON.stringify(ours.calls[0]?.args.p_config)).not.toMatch(/transfer|\+15550100123/);
  });

  it("createRelease reports a database failure without leaking the message", async () => {
    const { db } = fakeDb({ data: null, error: { message: "secret detail" } });
    const out = await createRelease({ service: db }, { tenantId: TENANT, agentId: AGENT, knowledgeVersionId: KV, compile });
    expect(out).toEqual({ ok: false, reason: "create_failed" });
  });

  it("approve calls the member function; a refusal (not owner or platform admin) is not_allowed", async () => {
    const ok = fakeDb({ data: null, error: null });
    expect(await approveRelease({ member: ok.db }, TENANT, REL)).toEqual({ ok: true, value: null });
    expect(ok.calls[0]).toEqual({ fn: RPC.agentReleaseApprove, args: { p_tenant_id: TENANT, p_release_id: REL } });
    const denied = fakeDb({ data: null, error: { message: "not allowed" } });
    expect(await approveRelease({ member: denied.db }, TENANT, REL)).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("rollback recompiles with current reviewed lines: a release with other fixed lines is refused", () => {
    const current = { fixedLinesSha256: currentFixedLinesSha256() };
    expect(rollbackGuard({ fixedLinesSha256: current.fixedLinesSha256 }, current)).toEqual({ ok: true, value: null });
    expect(rollbackGuard({ fixedLinesSha256: "0".repeat(64) }, current)).toEqual({ ok: false, reason: "fixed_lines_changed" });
  });
});
