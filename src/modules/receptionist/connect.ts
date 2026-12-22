/**
 * P51: connect a Phonic agent and a phone number to a business, or repair that connection. Dependencies are injected (no
 * provider or database import here).
 *
 * Order, inside one per-business lease: validate, check the platform has a Phonic key, read the business's agent row, check the
 * number is free, then Phonic: find an agent a crashed attempt left under our slug (else create one) with the holding greeting
 * and no tools; read every tool (one that is not ours stops here); revoke the old tool credential; create or update ALL of this
 * business's tools (names carry the agent id) with the header `Authorization: Bearer <agent id>.<secret>`; then ONE service-only database function, which needs the live lease,
 * activates the row, links the number and stores the secret's HASH. The secret is minted here, goes to Phonic once in the tools'
 * headers and is never stored, logged, returned or audited. Until the last step there is no live credential: the screen says
 * the connection did not finish and publishing is refused. An active agent is never replaced: only its number moves, or its
 * connection is repaired (new secret, all tools, prompt, greeting and tool list untouched).
 */
import { createHash } from "node:crypto";
import type { PhonicFailure, PhonicResult, PhonicWriter } from "@/integrations/phonic/client";
import { allToolDefinitions } from "./compile";
import { E164, type ConnectReason } from "./connect-model";
import { HOLDING_GREETING, HOLDING_PROMPT } from "./holding-lines";
import { foreignTool, type ReleaseDb } from "./releases";
import { providerTool } from "./tool-names";
import { SERVICE_RPC } from "./types";

const LEASE_SECONDS = 120;
/** No Phonic write starts later than this after the lease was taken: the lease, minus one provider call's timeout (20 s), minus a margin. */
const WRITE_WINDOW_MS = 95_000;

export interface AgentRow {
  id: string;
  status: string;
  providerAgentId: string;
  /** `agents.provider_project_id`: Phonic's project id, the value conversations and webhooks carry. */
  providerProject: string;
  /** The number linked to this agent (`phone_numbers.forwarding_did`), or null. A repair writes this one. */
  number: string | null;
}

export interface ConnectDeps {
  service: ReleaseDb;
  phonic: PhonicWriter;
  hasKey(): Promise<boolean>;
  /** The business's one Phonic agent row, or null. Throws when the database cannot be read. */
  loadAgent(tenantId: string): Promise<AgentRow | null>;
  /** The business that holds this Phonic agent id in our database, or null. */
  agentOwner(providerAgentId: string): Promise<string | null>;
  /** Another row, of any business, already holds the number (the row this agent's number would reuse does not count). */
  numberHeld(tenantId: string, agentId: string | null, number: string): Promise<boolean>;
  /** The host the tools call back (APP_BASE_URL, no trailing slash); empty when it is not set. */
  toolsBaseUrl: string;
  timezone: string;
  /** The one Phonic project name every business of this environment shares (config value, else "main"). Sent as `project`. */
  project: string;
  newSecret(): string;
  actor: string | null;
}

export type ConnectResult =
  | { ok: true; value: { state: "connected" | "number_changed" | "repaired"; agentId: string } }
  /** `changed`: something may already have been written. `numberOnly`: that was a change of the number, so the tools and the credential are as they were. */
  | { ok: false; reason: ConnectReason; changed: boolean; numberOnly?: boolean };

/** Derived from the business id, never its name: a name can change and can hold anything. Phonic slugs are lowercase letters, digits and hyphens. */
export const agentSlug = (tenantId: string): string => `oiee-${tenantId.toLowerCase()}`;

/** The business's agent id when it has no row yet: derived from the business id, so a retry after a failed first connect reuses the same tools instead of leaving orphans. */
export function agentIdOf(tenantId: string): string {
  const b = createHash("sha256").update(`oiee-agent:${tenantId}`).digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const secretHash = (secret: string): string => createHash("sha256").update(secret).digest("hex");

const phonicReason = (r: PhonicFailure): ConnectReason =>
  ({ invalid_request: "rejected", conflict: "conflict", not_found: "agent_gone", unauthorized: "key_refused", invalid_response: "unreadable", not_configured: "no_key" } as Partial<Record<PhonicFailure, ConnectReason>>)[r] ?? "phonic_unavailable";

/** An answer that says the request was refused: nothing was written. Anything else (a timeout, a 5xx, garbage) may have been. */
const REFUSED = new Set<PhonicFailure>(["invalid_request", "conflict", "not_found", "unauthorized", "not_configured"]);

const DB_REASONS: Record<string, ConnectReason> = {
  number_unavailable: "number_unavailable",
  agent_taken: "agent_taken",
  agent_conflict: "agent_taken",
  not_connectable: "not_connectable",
  invalid_number: "invalid_number",
  lease_lost: "in_progress",
};
const dbReason = (message: string): ConnectReason => DB_REASONS[Object.keys(DB_REASONS).find((k) => message.includes(k)) ?? ""] ?? "failed";

const customNumber = (number: string) => ({ phone_number: "custom", custom_phone_numbers: [number] });

/** `typed` is null for a repair: it takes the agent's own number from the row read after the lease. */
export async function connectAgent(deps: ConnectDeps, tenantId: string, typed: string | null, options: { repair?: boolean } = {}): Promise<ConnectResult> {
  if (typed !== null && !E164.test(typed)) return { ok: false, reason: "invalid_number", changed: false };
  if (!(await deps.hasKey())) return { ok: false, reason: "no_key", changed: false };
  if (!deps.toolsBaseUrl) return { ok: false, reason: "no_base_url", changed: false };
  // A self-created business connects only after its first payment; repair of an existing connection is exempt. Fails closed (L-048).
  if (!options.repair) {
    const spend = await deps.service.rpc(SERVICE_RPC.tenantMaySpend, { p_tenant: tenantId });
    if (spend.error || typeof spend.data !== "boolean") return { ok: false, reason: "failed", changed: false };
    if (!spend.data) return { ok: false, reason: "payment_required", changed: false };
  }
  const name = `agent-connect:${tenantId}`;
  const startedAt = Date.now(); // before the lease call: waiting for it counts against the write window
  const lease = await deps.service.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: name, p_seconds: LEASE_SECONDS });
  if (lease.error || typeof lease.data !== "string") return { ok: false, reason: "in_progress", changed: false };
  const token = lease.data;
  let changed = false;
  let late = false;
  let numberOnly = false;
  const fail = (reason: ConnectReason): ConnectResult => ({ ok: false, reason: late ? "timed_out" : reason, changed, ...(numberOnly ? { numberOnly } : {}) });
  /**
   * Every write to Phonic goes through here. A success or an unclear failure means something may have changed. A write that
   * would start after the lease may have expired is not made: another admin may hold the lease by then, and a late write
   * would put this attempt's dead secret into tools the other attempt already finished.
   */
  const write = async <T>(call: () => Promise<PhonicResult<T>>): Promise<PhonicResult<T>> => {
    if (Date.now() - startedAt > WRITE_WINDOW_MS) {
      late = true;
      return { ok: false, reason: "unavailable" };
    }
    const r = await call();
    if (r.ok || !REFUSED.has(r.reason)) changed = true;
    return r;
  };
  try {
    // Read again after the lease: another admin may have finished while this one waited (L-017).
    const row = await deps.loadAgent(tenantId);
    if (row?.status === "disabled") return fail("not_connectable");
    if (options.repair && row?.status !== "active") return fail("no_agent");
    const number = options.repair ? (row?.number ?? null) : typed;
    if (number === null) return fail("no_number");
    if (!E164.test(number)) return fail("invalid_number");
    if (await deps.numberHeld(tenantId, row?.id ?? null, number)) return fail("number_unavailable");

    if (row?.status === "active") {
      numberOnly = true;
      // The agent is never replaced, and its prompt, greeting and tool list are never touched. The number is written first on a
      // change and on a repair: a 404 says the agent is gone, and a number change that timed out after Phonic applied it is put right.
      const patched = await write(() => deps.phonic.updateAgent(row.providerAgentId, customNumber(number)));
      if (!patched.ok) return fail(phonicReason(patched.reason));
      if (!options.repair) return await save(deps, tenantId, row.id, row.providerProject, row.providerAgentId, number, null, token, fail);
    }

    const agentId = row?.id ?? agentIdOf(tenantId);
    let providerAgentId: string;
    let projectId: string | null;
    if (row?.status === "active") {
      providerAgentId = row.providerAgentId;
      projectId = row.providerProject;
    } else {
      // Until the owner publishes, callers hear this and nothing else. One body for a new agent and for one a crashed attempt left.
      const holding = { timezone: deps.timezone, ...customNumber(number), generate_welcome_message: false, welcome_message: HOLDING_GREETING, system_prompt: HOLDING_PROMPT, tools: [] };
      const slug = agentSlug(tenantId);
      const found = await deps.phonic.getAgent(slug, deps.project);
      if (found.ok) {
        // Never take one that another business holds in our database.
        const owner = await deps.agentOwner(found.data.id);
        if (owner !== null && owner !== tenantId) return fail("agent_taken");
        const patched = await write(() => deps.phonic.updateAgent(found.data.id, holding));
        if (!patched.ok) return fail(phonicReason(patched.reason));
        providerAgentId = found.data.id;
        projectId = found.data.projectId;
      } else if (found.reason === "not_found") {
        const created = await write(() => deps.phonic.createAgent(deps.project, { name: slug, ...holding }));
        if (!created.ok) return fail(phonicReason(created.reason));
        providerAgentId = created.data.id;
        // Conversations and webhooks carry the project ID; the list call takes the NAME. Store both, the id read back from Phonic.
        const back = await deps.phonic.getAgent(providerAgentId, deps.project);
        if (!back.ok) return fail(phonicReason(back.reason));
        projectId = back.data.projectId;
      } else {
        // Not knowing whether it exists is not a reason to create a second one.
        return fail(phonicReason(found.reason));
      }
    }
    if (!projectId) return fail("unreadable");

    // Every tool is read before the old credential is revoked or any tool is written: one that is not ours stops here (Q94).
    const tools: { tool: ReturnType<typeof providerTool>; id: string | null }[] = [];
    for (const def of allToolDefinitions(deps.toolsBaseUrl)) {
      const tool = providerTool(def, agentId);
      const got = await deps.phonic.getTool(tool.name, deps.project);
      if (got.ok && foreignTool(got.data.fields, tool)) return fail("tool_conflict");
      if (!got.ok && got.reason !== "not_found") return fail(phonicReason(got.reason));
      tools.push({ tool, id: got.ok ? got.data.id : null });
    }

    const secret = deps.newSecret();
    if (row) {
      // The old secret stops working before the new one is written anywhere; until the last step nothing is live.
      changed = true;
      const revoked = await deps.service.rpc(SERVICE_RPC.agentConnectRevoke, { p_tenant_id: tenantId, p_agent_id: agentId, p_lease: token, p_actor: deps.actor });
      if (revoked.error) return fail(dbReason(revoked.error.message));
      numberOnly = false; // the old credential is revoked: a failure from here on leaves the connection unfinished
    }
    const headers = { Authorization: `Bearer ${agentId}.${secret}` };
    for (const { tool: plain, id } of tools) {
      const tool = { ...plain, endpoint_headers: headers };
      if (id === null) {
        const created = await write(() => deps.phonic.createTool(deps.project, tool));
        if (!created.ok) return fail(created.reason === "conflict" ? "tool_conflict" : phonicReason(created.reason));
      } else {
        const patch: Record<string, unknown> = { ...tool };
        delete patch.type; // a tool's type cannot be changed
        const updated = await write(() => deps.phonic.updateTool(id, patch));
        if (!updated.ok) return fail(phonicReason(updated.reason));
      }
    }
    return await save(deps, tenantId, agentId, projectId, providerAgentId, number, secretHash(secret), token, fail);
  } catch {
    return fail("failed");
  } finally {
    await deps.service.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: name, p_token: token });
  }
}

async function save(
  deps: ConnectDeps, tenantId: string, agentId: string, projectId: string, providerAgentId: string, number: string,
  hash: string | null, lease: string, fail: (reason: ConnectReason) => ConnectResult,
): Promise<ConnectResult> {
  const { data, error } = await deps.service.rpc(SERVICE_RPC.agentConnect, {
    p_tenant_id: tenantId,
    p_agent_id: agentId,
    p_provider_project: projectId,
    p_provider_project_name: deps.project,
    p_provider_agent_id: providerAgentId,
    p_number: number,
    p_secret_hash: hash,
    p_actor: deps.actor,
    p_lease: lease,
  });
  if (error) return fail(dbReason(error.message));
  const state = (data as { state?: string } | null)?.state;
  return { ok: true, value: { state: state === "repaired" ? "repaired" : state === "number_changed" ? "number_changed" : "connected", agentId } };
}
