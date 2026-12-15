/**
 * Agent releases: compile and store, approve, the rollback guard, and (P50) publish to Phonic. Dependencies are injected.
 * A push comes only from the STORED release config, never a fresh compile.
 */
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { PhonicWriter } from "@/integrations/phonic/client";
import { allToolDefinitions, compileAgent, currentFixedLinesSha256, type CompileInput } from "./compile";
import { TRANSFER_TOOL_NAME } from "./transfer";
import { RPC, SERVICE_RPC } from "./types";

export interface RpcResult {
  data: unknown;
  error: { message: string } | null;
}

export interface ReleaseDb {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
}

export interface ReleaseDeps {
  /** Service-role client; createRelease uses a service-only function. */
  service: ReleaseDb;
  /** Signed-in member client; approval checks the role in the database. */
  member: ReleaseDb;
}

export interface CreateReleaseInput {
  tenantId: string;
  agentId: string;
  knowledgeVersionId: string;
  compile: CompileInput;
}

export type ReleaseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export async function createRelease(
  deps: Pick<ReleaseDeps, "service">,
  input: CreateReleaseInput,
): Promise<ReleaseResult<{ id: string; spanish: boolean }>> {
  const compiled = compileAgent(input.compile);
  const { data, error } = await deps.service.rpc(SERVICE_RPC.agentReleaseCreate, {
    p_tenant_id: input.tenantId,
    p_agent_id: input.agentId,
    p_knowledge_version_id: input.knowledgeVersionId,
    p_config: { agent: compiled.agent, tools: compiled.tools, ...(compiled.transfer ? { transfer: compiled.transfer } : {}) },
    p_fixed_lines_sha256: compiled.fixedLinesSha256,
    p_fixed_lines: compiled.fixedLines,
    p_spanish_coverage: compiled.spanishCoverage,
    p_additional_languages: compiled.additionalLanguages,
  });
  if (error || typeof data !== "string") return { ok: false, reason: "create_failed" };
  return { ok: true, value: { id: data, spanish: compiled.additionalLanguages.includes("es") } };
}

/** Owner or platform admin only: the database function enforces it; a refusal comes back as not_allowed. */
export async function approveRelease(
  deps: Pick<ReleaseDeps, "member">,
  tenantId: string,
  releaseId: string,
): Promise<ReleaseResult<null>> {
  const { error } = await deps.member.rpc(RPC.agentReleaseApprove, { p_tenant_id: tenantId, p_release_id: releaseId });
  if (error) return { ok: false, reason: "not_allowed" };
  return { ok: true, value: null };
}

/**
 * A release may be republished only when its fixed lines are the current ones. Otherwise the caller
 * must recompile and approve a new release, so an old safety line is never played again.
 */
export function rollbackGuard(
  release: { fixedLinesSha256: string },
  current: { fixedLinesSha256: string },
): ReleaseResult<null> {
  if (release.fixedLinesSha256 !== current.fixedLinesSha256) return { ok: false, reason: "fixed_lines_changed" };
  return { ok: true, value: null };
}

// ---------------------------------------------------------------- publish (P50)

export interface StoredRelease {
  id: string;
  tenantId: string;
  agentId: string;
  status: string;
  config: unknown;
  fixedLinesSha256: string;
  providerAgentId: string;
  providerProject: string;
}

export interface PublishDeps {
  /** Service-role client: the lease and the two release functions. */
  service: ReleaseDb;
  phonic: PhonicWriter;
  /** Reads the release and its agent for this tenant (null when there is none). */
  load(tenantId: string, releaseId: string): Promise<StoredRelease | null>;
  /** Our own https origin; the stored tool definitions must match the ones built for it exactly. */
  toolsBaseUrl: string;
  /**
   * Whether the agent has a non-revoked tool credential (P51's connect step minted it and set the agent's tool_secret once).
   * Publishing never handles the secret: the PATCH leaves template_variables out.
   */
  hasToolCredential(tenantId: string, agentId: string): Promise<boolean>;
}

export type PublishReason =
  | "not_found"
  | "not_publishable"
  | "fixed_lines_changed"
  | "invalid_config"
  | "transfer_not_allowed"
  | "not_connected"
  | "publish_in_progress"
  | "push_failed"
  | "mismatch"
  | "mark_failed";

const LEASE_SECONDS = 300;

const StoredConfig = z.object({
  agent: z
    .object({
      generate_welcome_message: z.literal(false),
      welcome_message: z.string(),
      system_prompt: z.string(),
      timezone: z.string(),
      default_language: z.literal("en"),
      additional_languages: z.array(z.string()),
      multilingual_mode: z.literal("request"),
      tools: z.array(z.string()),
    })
    .strict(),
  tools: z.array(z.record(z.string(), z.unknown())),
});

/**
 * Checks the stored config before any call: every tool is exactly one of our fixed definitions (nothing business-specific,
 * because Phonic tool names are shared by the whole organisation), the agent lists exactly those tools, and no transfer
 * (BLK-02: the transfer tool is never pushed, and the prompt must not promise it). The stored `transfer` key is ignored.
 */
export function checkStoredConfig(config: unknown, toolsBaseUrl: string): ReleaseResult<z.infer<typeof StoredConfig>> {
  const parsed = StoredConfig.safeParse(config);
  if (!parsed.success) return { ok: false, reason: "invalid_config" };
  const { agent, tools } = parsed.data;
  if (agent.tools.includes(TRANSFER_TOOL_NAME) || agent.system_prompt.includes(TRANSFER_TOOL_NAME) || tools.some((t) => t.name === TRANSFER_TOOL_NAME)) {
    return { ok: false, reason: "transfer_not_allowed" };
  }
  const known = new Map(allToolDefinitions(toolsBaseUrl).map((t) => [t.name as string, t]));
  const names = tools.map((t) => t.name);
  if (new Set(names).size !== names.length || tools.some((t) => !isDeepStrictEqual(t, known.get(t.name as string)))) {
    return { ok: false, reason: "invalid_config" };
  }
  if (!isDeepStrictEqual([...agent.tools].sort(), [...names].sort())) return { ok: false, reason: "invalid_config" };
  return { ok: true, value: parsed.data };
}

/**
 * Publishes (or rolls back to) a stored release: approved, or superseded for a roll back. Tools first, then the agent,
 * then the agent is read back and compared (prompt, welcome message, tool names, and that the tool secret is still set); only then does the database say published. One publisher per agent at a time
 * (a lease); the mark needs the live lease. A retry after a crash between the push and the mark pushes the same bytes
 * again and converges. A failure or mismatch never marks anything published.
 */
export async function publishRelease(
  deps: PublishDeps,
  tenantId: string,
  releaseId: string,
): Promise<ReleaseResult<{ version: number }>> {
  const first = await deps.load(tenantId, releaseId);
  if (!first) return { ok: false, reason: "not_found" };
  if (first.status !== "approved" && first.status !== "superseded") return { ok: false, reason: "not_publishable" };
  const guard = rollbackGuard(first, { fixedLinesSha256: currentFixedLinesSha256() });
  if (!guard.ok) return guard;
  const checked = checkStoredConfig(first.config, deps.toolsBaseUrl);
  if (!checked.ok) return checked;
  if (!(await deps.hasToolCredential(tenantId, first.agentId))) return { ok: false, reason: "not_connected" };

  const lease = await deps.service.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: `agent-publish:${first.agentId}`, p_seconds: LEASE_SECONDS });
  if (lease.error || typeof lease.data !== "string") return { ok: false, reason: "publish_in_progress" };
  const token = lease.data;
  const fail = async (reason: PublishReason): Promise<ReleaseResult<never>> => {
    await deps.service.rpc(SERVICE_RPC.agentReleasePublishFailed, { p_tenant_id: tenantId, p_release_id: releaseId, p_reason: reason });
    return { ok: false, reason };
  };
  try {
    // Another publisher may have finished while this one waited for the lease: look again (L-017).
    const rel = await deps.load(tenantId, releaseId);
    if (!rel || (rel.status !== "approved" && rel.status !== "superseded")) return { ok: false, reason: "not_publishable" };
    const { agent, tools } = checked.value;
    for (const tool of tools) {
      const r = await deps.phonic.upsertTool(rel.providerProject, tool as { name: string });
      if (!r.ok) return fail("push_failed");
    }
    const patched = await deps.phonic.updateAgent(rel.providerProject, rel.providerAgentId, agent);
    if (!patched.ok) return fail("push_failed");
    const back = await deps.phonic.getAgent(rel.providerProject, rel.providerAgentId);
    if (!back.ok) return fail("push_failed");
    const same =
      back.data.system_prompt === agent.system_prompt &&
      back.data.welcome_message === agent.welcome_message &&
      isDeepStrictEqual([...back.data.tools].sort(), [...agent.tools].sort()) &&
      // Phonic returned template_variables without the tool secret (a field that is absent is not a failure).
      back.data.toolSecretSet !== false;
    if (!same) return fail("mismatch");
    const mark = await deps.service.rpc(SERVICE_RPC.agentReleaseMarkPublished, { p_tenant_id: tenantId, p_release_id: releaseId, p_lease: token });
    if (mark.error || typeof mark.data !== "number") return fail("mark_failed");
    return { ok: true, value: { version: mark.data } };
  } finally {
    await deps.service.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: `agent-publish:${first.agentId}`, p_token: token });
  }
}
