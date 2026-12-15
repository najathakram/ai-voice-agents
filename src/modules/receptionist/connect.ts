/**
 * P51: connect a Phonic agent and a phone number to a business. Dependencies are injected (no provider or database import here).
 *
 * Order, inside one per-business lease: validate, check the platform has a Phonic key, read the business's agent row, check the
 * number is free, then Phonic (find an agent a crashed attempt left under our slug, else create one with the holding greeting and
 * the tool secret), then ONE service-only database function that activates the row, links the number and stores the secret's
 * HASH. The secret is minted here, goes to Phonic once and is never stored, logged, returned or audited. A crash between the two
 * steps leaves an agent in Phonic that the next attempt finds by slug and gives a new secret.
 */
import { createHash } from "node:crypto";
import type { PhonicAgentAdmin, PhonicWriter } from "@/integrations/phonic/client";
import { E164, type ConnectReason } from "./connect-model";
import { HOLDING_GREETING, HOLDING_PROMPT } from "./holding-lines";
import type { ReleaseDb } from "./releases";
import { SERVICE_RPC } from "./types";

const LEASE_SECONDS = 120;

export interface AgentRow {
  id: string;
  status: string;
  providerAgentId: string;
  /** `agents.provider_project_id`: Phonic's project id, the value conversations and webhooks carry. */
  providerProject: string;
}

export interface ConnectDeps {
  service: ReleaseDb;
  phonic: Pick<PhonicWriter, "updateAgent"> & PhonicAgentAdmin;
  hasKey(): Promise<boolean>;
  /** The business's one Phonic agent row, or null. Throws when the database cannot be read. */
  loadAgent(tenantId: string): Promise<AgentRow | null>;
  /** The business that holds this Phonic agent id in our database, or null. */
  agentOwner(providerAgentId: string): Promise<string | null>;
  /** The number is a public or forwarding number of any other row of any business. */
  numberHeld(tenantId: string, number: string): Promise<boolean>;
  timezone: string;
  /** The one Phonic project name every business of this environment shares (config value, else "main"). Sent as `project`. */
  project: string;
  newId(): string;
  newSecret(): string;
  actor: string | null;
}

export type ConnectResult = { ok: true; value: { state: "connected" | "number_changed"; agentId: string } } | { ok: false; reason: ConnectReason };

/** Derived from the business id, never its name: a name can change and can hold anything. Phonic slugs are lowercase letters, digits and hyphens. */
export const agentSlug = (tenantId: string): string => `oiee-${tenantId.toLowerCase()}`;

export const secretHash = (secret: string): string => createHash("sha256").update(secret).digest("hex");

const phonicReason = (r: "unauthorized" | "invalid_request" | "conflict" | string): ConnectReason =>
  r === "invalid_request" ? "rejected" : r === "conflict" ? "conflict" : r === "unauthorized" ? "key_refused" : "phonic_unavailable";

const DB_REASONS: Record<string, ConnectReason> = {
  number_unavailable: "number_unavailable",
  agent_taken: "agent_taken",
  agent_conflict: "agent_taken",
  already_active: "failed",
  not_connectable: "not_connectable",
  invalid_number: "invalid_number",
};
const dbReason = (message: string): ConnectReason => DB_REASONS[Object.keys(DB_REASONS).find((k) => message.includes(k)) ?? ""] ?? "failed";

const customNumber = (number: string) => ({ phone_number: "custom", custom_phone_numbers: [number] });

export async function connectAgent(deps: ConnectDeps, tenantId: string, number: string): Promise<ConnectResult> {
  if (!E164.test(number)) return { ok: false, reason: "invalid_number" };
  if (!(await deps.hasKey())) return { ok: false, reason: "no_key" };
  const name = `agent-connect:${tenantId}`;
  const lease = await deps.service.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: name, p_seconds: LEASE_SECONDS });
  if (lease.error || typeof lease.data !== "string") return { ok: false, reason: "in_progress" };
  const token = lease.data;
  try {
    // Read again after the lease: another admin may have finished while this one waited (L-017).
    const row = await deps.loadAgent(tenantId);
    if (row?.status === "disabled") return { ok: false, reason: "not_connectable" };
    if (await deps.numberHeld(tenantId, number)) return { ok: false, reason: "number_unavailable" };

    if (row?.status === "active") {
      // Never replaced here: only the number moves. No secret is minted or sent.
      const patched = await deps.phonic.updateAgent(deps.project, row.providerAgentId, customNumber(number));
      if (!patched.ok) return { ok: false, reason: phonicReason(patched.reason) };
      return await save(deps, tenantId, row.id, row.providerProject, row.providerAgentId, number, null);
    }

    const agentId = row?.id ?? deps.newId();
    const secret = deps.newSecret();
    const bearer = `${agentId}.${secret}`;
    const found = await deps.phonic.findAgent(deps.project, agentSlug(tenantId));
    let providerAgentId: string;
    if (found.ok) {
      // A crashed attempt created it. Never take one that another business holds in our database.
      const owner = await deps.agentOwner(found.data.id);
      if (owner !== null && owner !== tenantId) return { ok: false, reason: "agent_taken" };
      const patched = await deps.phonic.updateAgent(deps.project, found.data.id, { ...customNumber(number), template_variables: { tool_secret: bearer } });
      if (!patched.ok) return { ok: false, reason: phonicReason(patched.reason) };
      providerAgentId = found.data.id;
    } else if (found.reason === "not_found") {
      const created = await deps.phonic.createAgent(deps.project, {
        slug: agentSlug(tenantId),
        timezone: deps.timezone,
        ...customNumber(number),
        generate_welcome_message: false,
        welcome_message: HOLDING_GREETING,
        system_prompt: HOLDING_PROMPT,
        tools: [],
        template_variables: { tool_secret: bearer },
      });
      if (!created.ok) return { ok: false, reason: phonicReason(created.reason) };
      providerAgentId = created.data.id;
    } else {
      // Not knowing whether it exists is not a reason to create a second one.
      return { ok: false, reason: phonicReason(found.reason) };
    }
    // Conversations and webhooks carry the project ID; the list call takes the NAME. Store both, the id read back from Phonic.
    const back = await deps.phonic.findAgent(deps.project, providerAgentId);
    if (!back.ok) return { ok: false, reason: phonicReason(back.reason === "not_found" ? "unavailable" : back.reason) };
    return await save(deps, tenantId, agentId, back.data.projectId, providerAgentId, number, secretHash(secret));
  } catch {
    return { ok: false, reason: "failed" };
  } finally {
    await deps.service.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: name, p_token: token });
  }
}

async function save(deps: ConnectDeps, tenantId: string, agentId: string, projectId: string, providerAgentId: string, number: string, hash: string | null): Promise<ConnectResult> {
  const { data, error } = await deps.service.rpc(SERVICE_RPC.agentConnect, {
    p_tenant_id: tenantId,
    p_agent_id: agentId,
    p_provider_project: projectId,
    p_provider_project_name: deps.project,
    p_provider_agent_id: providerAgentId,
    p_number: number,
    p_secret_hash: hash,
    p_actor: deps.actor,
  });
  if (error) return { ok: false, reason: dbReason(error.message) };
  const state = (data as { state?: string } | null)?.state;
  return { ok: true, value: { state: state === "number_changed" ? "number_changed" : "connected", agentId } };
}
