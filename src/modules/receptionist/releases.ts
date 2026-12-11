/**
 * Agent releases: compile and store, approve, and the rollback guard. No Phonic calls here;
 * publishing to Phonic is wired later (L4). Dependencies are injected.
 */
import { compileAgent, type CompileInput } from "./compile";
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
