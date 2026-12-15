import "server-only";
import { isDeepStrictEqual } from "node:util";
import { createPhonicClient } from "@/integrations/phonic/client";
import { createClient } from "@/lib/supabase/server";
import { getConfig } from "@/server/config";
import { createServiceClient } from "@/server/supabase-admin";
import { compileAgent, type CompileInput } from "./compile";
import type { PublishDeps, StoredRelease } from "./releases";
import { KnowledgeContentSchema } from "./types";

/**
 * P50: the database and provider wiring for publishing. Reads for the screen go through the member's own client (RLS);
 * the push reads the release with the service role, filtered by the tenant the action already checked.
 */

export interface PublishView {
  /** `agent`: this business has no Phonic agent yet; `key`: the platform has no Phonic key. Both are the platform admin's job. */
  missing: "agent" | "key" | null;
  /** The release callers hear now: its version and when it went out. */
  live: { version: number; publishedAt: string } | null;
  /** Published facts differ from what is live (or nothing is live yet and there are published facts). */
  hasChanges: boolean;
  hasKnowledge: boolean;
  canRollBack: boolean;
}

export type Ctx = { agentId: string; knowledgeVersionId: string; compile: CompileInput } | { error: "not_connected" | "no_knowledge" | "failed" };

/** The compile input for this business from its PUBLISHED facts. Transfer is never given (BLK-02). */
export async function compileForTenant(tenantId: string, tenant: { name: string; timezone: string }): Promise<Ctx> {
  const supabase = await createClient();
  const [agent, knowledge] = await Promise.all([
    supabase.from("agents").select("id").eq("tenant_id", tenantId).eq("provider", "phonic").order("created_at").limit(1).maybeSingle(),
    supabase.from("knowledge_versions").select("id, content, published_at").eq("tenant_id", tenantId).eq("status", "published").maybeSingle(),
  ]);
  if (agent.error || knowledge.error) return { error: "failed" };
  if (!agent.data) return { error: "not_connected" };
  const content = knowledge.data ? KnowledgeContentSchema.safeParse(knowledge.data.content) : null;
  if (!knowledge.data || !content?.success) return { error: "no_knowledge" };
  const baseUrl = (await getConfig()).APP_BASE_URL;
  if (!baseUrl) return { error: "failed" };
  return {
    agentId: agent.data.id as string,
    knowledgeVersionId: knowledge.data.id as string,
    compile: {
      tenant,
      knowledge: content.data,
      publishedAt: knowledge.data.published_at as string,
      translations: [],
      tools: { baseUrl },
      spanishEvalPassed: false,
    },
  };
}

export async function loadPublishView(tenantId: string, tenant: { name: string; timezone: string }): Promise<PublishView | null> {
  try {
    const supabase = await createClient();
    const [ctx, key] = await Promise.all([compileForTenant(tenantId, tenant), getConfig().then((c) => Boolean(c.PHONIC_API_KEY))]);
    if ("error" in ctx && ctx.error === "failed") return null;
    const agentRow = await supabase.from("agents").select("id, published_version").eq("tenant_id", tenantId).eq("provider", "phonic").order("created_at").limit(1).maybeSingle();
    if (agentRow.error) return null;
    const connected = agentRow.data ? await hasToolCredential(tenantId, agentRow.data.id as string) : false;
    const missing = !agentRow.data || !connected ? "agent" : !key ? "key" : null;
    const hasKnowledge = !("error" in ctx);
    if (!agentRow.data) return { missing, live: null, hasChanges: false, hasKnowledge, canRollBack: false };
    const rels = await supabase
      .from("agent_releases")
      .select("status, config, updated_at")
      .eq("tenant_id", tenantId)
      .eq("agent_id", agentRow.data.id as string)
      .in("status", ["published", "superseded"])
      .order("updated_at", { ascending: false })
      .limit(10);
    if (rels.error) return null;
    const live = rels.data.find((r) => r.status === "published");
    const liveConfig = live?.config as { agent?: unknown; tools?: unknown } | undefined;
    let hasChanges = false;
    if (!("error" in ctx)) {
      const c = compileAgent(ctx.compile);
      hasChanges = !liveConfig || !isDeepStrictEqual({ agent: c.agent, tools: c.tools }, { agent: liveConfig.agent, tools: liveConfig.tools });
    }
    return {
      missing,
      live: live ? { version: Number(agentRow.data.published_version ?? 1), publishedAt: live.updated_at as string } : null,
      hasChanges,
      hasKnowledge,
      canRollBack: rels.data.some((r) => r.status === "superseded"),
    };
  } catch {
    return null;
  }
}

/** The release row and its agent, for one tenant. Null when it is not this tenant's. */
export async function loadStoredRelease(tenantId: string, releaseId: string): Promise<StoredRelease | null> {
  const { data, error } = await createServiceClient()
    .from("agent_releases")
    .select("id, tenant_id, agent_id, status, config, fixed_lines_sha256, agents!inner(provider_agent_id, provider_project_id)")
    .eq("tenant_id", tenantId)
    .eq("id", releaseId)
    .maybeSingle();
  if (error || !data) return null;
  const agent = (Array.isArray(data.agents) ? data.agents[0] : data.agents) as { provider_agent_id: string; provider_project_id: string } | undefined;
  if (!agent) return null;
  return {
    id: data.id as string,
    tenantId: data.tenant_id as string,
    agentId: data.agent_id as string,
    status: data.status as string,
    config: data.config,
    fixedLinesSha256: data.fixed_lines_sha256 as string,
    providerAgentId: agent.provider_agent_id,
    providerProject: agent.provider_project_id,
  };
}

/** True when the agent has a non-revoked tool credential row. Tenant-scoped, service role, selects no hash. */
export async function hasToolCredential(tenantId: string, agentId: string): Promise<boolean> {
  const { data, error } = await createServiceClient()
    .from("tool_credentials")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("agent_id", agentId)
    .eq("revoked", false)
    .limit(1);
  return !error && data.length > 0;
}

/**
 * The push dependencies. Publishing never handles the tool secret: P51's connect step mints it, stores its hash through
 * tool_credential_rotate_service and sets the agent's template_variables.tool_secret once. Publish only needs that credential to exist.
 */
export async function publishDeps(): Promise<PublishDeps | null> {
  const baseUrl = (await getConfig()).APP_BASE_URL;
  if (!baseUrl) return null;
  return {
    service: createServiceClient(),
    phonic: createPhonicClient(),
    load: loadStoredRelease,
    toolsBaseUrl: baseUrl.replace(/\/+$/, ""),
    hasToolCredential,
  };
}
