/**
 * Agent releases: compile and store, approve, the rollback guard, and (P50) publish to Phonic. Dependencies are injected.
 * A push comes only from the STORED release config, never a fresh compile.
 */
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { PhonicWriter } from "@/integrations/phonic/client";
import { allToolDefinitions, compileAgent, currentFixedLinesSha256, type CompileInput } from "./compile";
import { E164_RE, TRANSFER_TOOL_NAME, transferToolConfig } from "./transfer";
import { providerPrompt, providerTool, providerToolName, toProviderConfig } from "./tool-names";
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

/** The compile of one business's agent: provider tool names (P51), no headers. This is what a release stores and what the screen compares. */
export function compileForAgent(input: CompileInput, agentId: string) {
  const compiled = compileAgent({ ...input, renameTools: (t) => providerPrompt(t, agentId) });
  return { compiled, ...toProviderConfig(compiled.agent, compiled.tools, agentId) };
}

export async function createRelease(
  deps: Pick<ReleaseDeps, "service">,
  input: CreateReleaseInput,
): Promise<ReleaseResult<{ id: string; spanish: boolean }>> {
  const { compiled, agent, tools } = compileForAgent(input.compile, input.agentId);
  const { data, error } = await deps.service.rpc(SERVICE_RPC.agentReleaseCreate, {
    p_tenant_id: input.tenantId,
    p_agent_id: input.agentId,
    p_knowledge_version_id: input.knowledgeVersionId,
    p_config: { agent, tools },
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
}

export interface PublishDeps {
  /** Service-role client: the lease and the two release functions. */
  service: ReleaseDb;
  phonic: PhonicWriter;
  /** Reads the release and its agent for this tenant (null when there is none). */
  load(tenantId: string, releaseId: string): Promise<StoredRelease | null>;
  /** Our own https origin; the stored tool definitions must match the ones built for it exactly. */
  toolsBaseUrl: string;
  /** The business's active transfer number if it may be used (not one of our numbers), else null. Read now, never from the release. */
  transferDestination(tenantId: string): Promise<string | null>;
  /** Whether the agent has a non-revoked tool credential: the connect step minted it and wrote it into this agent's tools. Publishing never handles the secret. */
  hasToolCredential(tenantId: string, agentId: string): Promise<boolean>;
  /** Q104: false for a suspended or lapsed business (billing/service-state.ts); a state that cannot be read is true. */
  inService(tenantId: string): Promise<boolean>;
}

export type PublishReason =
  | "not_found"
  | "not_in_service"
  | "not_publishable"
  | "fixed_lines_changed"
  | "invalid_config"
  | "transfer_not_allowed"
  | "transfer_changed"
  | "not_connected"
  | "tool_conflict"
  | "tool_missing"
  | "publish_in_progress"
  | "push_failed"
  | "mismatch"
  | "mark_failed";

const LEASE_SECONDS = 300;

// The pricing tool as releases stored it before Q175: still ours, so a service-hold restore can send it back.
const oldPricing = (tool: Record<string, unknown>) => ({
  ...tool,
  parameters: (tool.parameters as { name: string }[]).map((p) => (p.name === "service_key" ? { ...p, description: "The service the caller asks about." } : p)),
});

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
      // Absent in a release made before it was sent.
      boosted_keywords: z.array(z.string()).optional(),
    })
    .strict(),
  tools: z.array(z.record(z.string(), z.unknown())),
});

/**
 * Checks the stored config before any call: every tool is exactly one of our fixed definitions under this agent's provider
 * name (no header, no secret), the agent lists exactly those tools, and the transfer tool only when it is exactly the tool for
 * `transferTo`, the business's active destination now (P60: the stored config never chooses the number). A prompt that names the
 * transfer tool without the tool is refused. The stored `transfer` key is ignored.
 */
export function checkStoredConfig(config: unknown, toolsBaseUrl: string, agentId: string, transferTo: string | null): ReleaseResult<z.infer<typeof StoredConfig>> {
  const parsed = StoredConfig.safeParse(config);
  if (!parsed.success) return { ok: false, reason: "invalid_config" };
  const { agent, tools } = parsed.data;
  const transferName = providerToolName(TRANSFER_TOOL_NAME, agentId);
  const transferTool = tools.find((t) => t.name === transferName);
  // The plain name is never ours (provider names carry a suffix); the provider name needs its tool.
  if (agent.tools.includes(TRANSFER_TOOL_NAME) || tools.some((t) => t.name === TRANSFER_TOOL_NAME) || (!transferTool && agent.system_prompt.includes(TRANSFER_TOOL_NAME))) {
    return { ok: false, reason: "transfer_not_allowed" };
  }
  if (transferTool) {
    if (!agent.tools.includes(transferName)) return { ok: false, reason: "transfer_not_allowed" };
    const wanted = (to: unknown) => typeof to === "string" && E164_RE.test(to) && isDeepStrictEqual(transferTool, providerTool(transferToolConfig(to), agentId));
    if (!(transferTo !== null && wanted(transferTo))) {
      // A well-formed tool for another number: the number was changed or switched off since this release went out.
      return { ok: false, reason: wanted(transferTool.phone_number) ? "transfer_changed" : "transfer_not_allowed" };
    }
  }
  // Each stored tool is one of our fixed definitions under THIS agent's provider name, and nothing else.
  const known = new Map(allToolDefinitions(toolsBaseUrl).map((t) => [providerToolName(t.name, agentId), providerTool(t, agentId)]));
  const names = tools.map((t) => t.name);
  // A "{{" in the prompt or welcome message would be filled in as a template variable by Phonic.
  if (agent.system_prompt.includes("{{") || agent.welcome_message.includes("{{")) return { ok: false, reason: "invalid_config" };
  const ours = (t: Record<string, unknown>) => {
    const want = known.get(t.name as string);
    return want !== undefined && (isDeepStrictEqual(t, want) || (t.name === providerToolName("pricing", agentId) && isDeepStrictEqual(t, oldPricing(want))));
  };
  if (new Set(names).size !== names.length || tools.some((t) => t !== transferTool && !ours(t))) {
    return { ok: false, reason: "invalid_config" };
  }
  if (!isDeepStrictEqual([...agent.tools].sort(), [...names].sort())) return { ok: false, reason: "invalid_config" };
  return { ok: true, value: parsed.data };
}

// endpoint_headers is not compared and never sent by a publish: it holds the secret the connect step wrote.
const TOOL_FIELDS = ["description", "type", "execution_mode", "endpoint_method", "endpoint_url", "endpoint_timeout_ms", "require_speech_before_tool_call", "uninterruptible"] as const;
const TRANSFER_TYPE = "built_in_transfer_to_phone_number";
const PARAM_FIELDS = ["type", "description", "is_required", "location", "enum_values"] as const;

const originOf = (url: unknown): string | null => {
  try {
    return typeof url === "string" ? new URL(url).origin : null;
  } catch {
    return null;
  }
};

/** A tool Phonic holds under one of our names that is not ours to change: another type, or a webhook tool at another origin. */
export function foreignTool(existing: Record<string, unknown>, ours: Record<string, unknown>): boolean {
  // A read without a type is unknown, not foreign: refusing it would stop every publish, repair and restore.
  if (existing.type !== undefined && existing.type !== ours.type) return true;
  if (ours.type === TRANSFER_TYPE) return false; // no endpoint to compare
  const origin = originOf(ours.endpoint_url);
  return origin === null || originOf(existing.endpoint_url) !== origin;
}

/** Phonic's copy of a tool and ours say the same thing (parameters matched by name: Phonic does not keep their order). */
function sameTool(existing: Record<string, unknown>, ours: Record<string, unknown>): boolean {
  // The built-in transfer tool has no endpoint or parameters: every field we send is compared.
  if (ours.type === TRANSFER_TYPE) return Object.keys(ours).every((f) => isDeepStrictEqual(existing[f], ours[f]));
  if (!TOOL_FIELDS.every((f) => isDeepStrictEqual(existing[f], ours[f]))) return false;
  const theirs = existing.parameters;
  const mine = ours.parameters;
  if (!Array.isArray(theirs) || !Array.isArray(mine) || theirs.length !== mine.length) return false;
  const byName = new Map(theirs.map((p: Record<string, unknown>) => [p.name, p]));
  return mine.every((p: Record<string, unknown>) => {
    const t = byName.get(p.name);
    return t !== undefined && PARAM_FIELDS.every((f) => isDeepStrictEqual((t as Record<string, unknown>)[f], p[f]));
  });
}

/**
 * Publishes (or rolls back to) a stored release: approved, or superseded for a roll back. In order: look at the agent
 * (its project) and every tool first, writing nothing; refuse if a same-named tool is of another type or points at another
 * origin (another environment shares this Phonic organisation); save the durable "update started" marker; then tools, then the agent, then
 * read the agent back and compare; only then does the database say published and clear the marker. One publisher per agent
 * at a time (a lease); the marker and the mark need the live lease. A failed push leaves the marker set, so the screen says
 * the update did not finish; a retry after a crash pushes the same bytes and converges.
 */
export async function publishRelease(
  deps: PublishDeps,
  tenantId: string,
  releaseId: string,
  actorId: string | null = null,
  /**
   * true: the owner's roll back after an unfinished publish, the release that is still published is sent again.
   * "restore" (Q104, the service hold only): the published release goes back to a business that is in service again, whatever
   * fixed lines it was made with, since it is what callers heard before; any other release is refused.
   */
  resend: boolean | "restore" = false,
): Promise<ReleaseResult<{ version: number }>> {
  const first = await deps.load(tenantId, releaseId);
  if (!first) return { ok: false, reason: "not_found" };
  const restore = resend === "restore";
  const sendable = (status: string) => (restore ? status === "published" : status === "approved" || status === "superseded" || (resend && status === "published"));
  if (!sendable(first.status)) return { ok: false, reason: "not_publishable" };
  const guard = rollbackGuard(first, { fixedLinesSha256: restore ? first.fixedLinesSha256 : currentFixedLinesSha256() });
  if (!guard.ok) return guard;
  const checked = checkStoredConfig(first.config, deps.toolsBaseUrl, first.agentId, await deps.transferDestination(tenantId));
  if (!checked.ok) return checked;
  if (!(await deps.hasToolCredential(tenantId, first.agentId))) return { ok: false, reason: "not_connected" };

  const leaseName = `agent-publish:${first.agentId}`;
  const lease = await deps.service.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: leaseName, p_seconds: LEASE_SECONDS });
  // A lease that could not be asked for is a failure (it alerts); only a lease someone holds means "busy".
  if (lease.error) return { ok: false, reason: "push_failed" };
  if (typeof lease.data !== "string") return { ok: false, reason: "publish_in_progress" };
  const token = lease.data;
  // `audit` is what the audit row says (push_<provider reason>); `reason` is what the caller gets.
  const fail = async (reason: PublishReason, audit: string = reason): Promise<ReleaseResult<never>> => {
    await deps.service.rpc(SERVICE_RPC.agentReleasePublishFailed, { p_tenant_id: tenantId, p_release_id: releaseId, p_reason: audit, p_actor: actorId });
    return { ok: false, reason };
  };
  try {
    // Another publisher may have finished while this one waited for the lease: look again (L-017).
    const rel = await deps.load(tenantId, releaseId);
    if (!rel || !sendable(rel.status)) return { ok: false, reason: "not_publishable" };
    // Under the lease, so a publish never overwrites the holding line the service hold just put there (Q104).
    if (!(await deps.inService(tenantId))) return { ok: false, reason: "not_in_service" };
    const { agent, tools } = checked.value;

    // Reads only: the agent, then every tool. A publish updates the connection's tools by id and creates none (but the transfer tool): a missing
    // tool means the connection is broken, and only a platform admin's repair (which also writes the headers) fixes that.
    const before = await deps.phonic.getAgent(rel.providerAgentId);
    if (!before.ok) return fail("push_failed", `push_${before.reason}`);
    if (!before.data.project) return fail("push_failed", "push_no_project");
    const project = before.data.project;
    const writes: { tool: Record<string, unknown>; id: string | null }[] = [];
    for (const tool of tools) {
      const got = await deps.phonic.getTool(tool.name as string, project);
      // The transfer tool is the one tool a publish creates: it has no endpoint and no secret, so connect never writes it.
      if (!got.ok && got.reason === "not_found" && tool.type === TRANSFER_TYPE) {
        writes.push({ tool, id: null });
        continue;
      }
      if (!got.ok && got.reason === "not_found") return fail("tool_missing");
      if (!got.ok) return fail("push_failed", `push_${got.reason}`);
      if (foreignTool(got.data.fields, tool)) return fail("tool_conflict");
      if (!sameTool(got.data.fields, tool)) writes.push({ tool, id: got.data.id });
    }

    const begun = await deps.service.rpc(SERVICE_RPC.agentReleasePublishBegin, { p_tenant_id: tenantId, p_release_id: releaseId, p_lease: token, p_actor: actorId });
    if (begun.error) return fail("push_failed", "push_begin_failed");
    for (const w of writes) {
      // PATCH is partial: the stored tool has no endpoint_headers, so the secret the connect step wrote stays as it is.
      const r = w.id === null ? await deps.phonic.createTool(project, w.tool as { name: string }) : await deps.phonic.updateTool(w.id, w.tool);
      if (!r.ok) return r.reason === "conflict" ? fail("tool_conflict", "push_conflict") : fail("push_failed", `push_${r.reason}`);
    }
    const patched = await deps.phonic.updateAgent(rel.providerAgentId, agent);
    if (!patched.ok) return fail("push_failed", `push_${patched.reason}`);
    const back = await deps.phonic.getAgent(rel.providerAgentId);
    if (!back.ok) return fail("push_failed", `push_${back.reason}`);
    const same =
      back.data.system_prompt === agent.system_prompt &&
      back.data.welcome_message === agent.welcome_message &&
      isDeepStrictEqual([...back.data.tools].sort(), [...agent.tools].sort()) &&
      (agent.boosted_keywords === undefined || isDeepStrictEqual([...(back.data.boosted_keywords ?? [])].sort(), [...agent.boosted_keywords].sort())) &&
      (back.data.generateWelcomeMessage ?? false) === false;
    if (!same) return fail("mismatch");
    const mark = await deps.service.rpc(SERVICE_RPC.agentReleaseMarkPublished, { p_tenant_id: tenantId, p_release_id: releaseId, p_lease: token, p_actor: actorId });
    if (mark.error || typeof mark.data !== "number") return fail("mark_failed");
    return { ok: true, value: { version: mark.data } };
  } finally {
    await deps.service.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: leaseName, p_token: token });
  }
}
