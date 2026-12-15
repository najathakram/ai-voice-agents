import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { createPhonicClient } from "@/integrations/phonic/client";
import { getConfig } from "@/server/config";
import { createServiceClient } from "@/server/supabase-admin";
import type { AgentRow, ConnectDeps } from "./connect";

/**
 * P51: database and provider wiring for the connect step. Service role, and every statement is filtered by the business id the
 * admin action already checked. All businesses of one environment share one Phonic project.
 */

export const PHONIC_PROJECT = "main";

export async function loadAgentRow(tenantId: string): Promise<AgentRow | null> {
  const { data, error } = await createServiceClient()
    .from("agents")
    .select("id, status, provider_agent_id, provider_project_id")
    .eq("tenant_id", tenantId)
    .eq("provider", "phonic")
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (error) throw new Error("agent_lookup_failed");
  return data ? { id: data.id as string, status: data.status as string, providerAgentId: data.provider_agent_id as string, providerProject: data.provider_project_id as string } : null;
}

export async function connectDeps(tenantId: string, actor: string | null): Promise<ConnectDeps | null> {
  const db = createServiceClient();
  const tenant = await db.from("tenants").select("timezone").eq("id", tenantId).maybeSingle();
  if (tenant.error || !tenant.data) return null;
  return {
    service: db,
    phonic: createPhonicClient(),
    hasKey: async () => Boolean((await getConfig()).PHONIC_API_KEY),
    loadAgent: loadAgentRow,
    async agentOwner(providerAgentId) {
      const { data, error } = await db.from("agents").select("tenant_id").eq("provider", "phonic").eq("provider_agent_id", providerAgentId).maybeSingle();
      if (error) throw new Error("agent_lookup_failed");
      return (data?.tenant_id as string | undefined) ?? null;
    },
    async numberHeld(tenantId, number) {
      // The database decides again inside the transaction; this only spares a Phonic agent for a number we would refuse.
      const { data, error } = await db.from("phone_numbers").select("tenant_id, public_number").or(`public_number.eq.${number},forwarding_did.eq.${number}`);
      if (error) throw new Error("number_lookup_failed");
      return (data ?? []).some((r) => r.public_number === number || r.tenant_id !== tenantId);
    },
    timezone: tenant.data.timezone as string,
    project: PHONIC_PROJECT,
    newId: () => randomUUID(),
    // base64url has no dot, so `<agent id>.<secret>` splits in two parts.
    newSecret: () => randomBytes(32).toString("base64url"),
    actor,
  };
}

export type ConnectState = { key: boolean; agent: { status: string; published: boolean } | null; number: string | null };

/** What the tenant page shows. Reads only: no secret, hash or provider id leaves this function. */
export async function loadConnectState(tenantId: string): Promise<ConnectState | null> {
  try {
    const db = createServiceClient();
    const agent = await loadAgentRow(tenantId);
    const published = agent ? await db.from("agents").select("published_version").eq("id", agent.id).eq("tenant_id", tenantId).maybeSingle() : null;
    if (published?.error) return null;
    const numbers = agent ? await db.from("phone_numbers").select("forwarding_did").eq("tenant_id", tenantId).eq("agent_id", agent.id).maybeSingle() : null;
    if (numbers?.error) return null;
    return { key: Boolean((await getConfig()).PHONIC_API_KEY), agent: agent ? { status: agent.status, published: published?.data?.published_version != null } : null, number: (numbers?.data?.forwarding_did as string | undefined) ?? null };
  } catch {
    return null;
  }
}
