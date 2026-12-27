import "server-only";
import { isDeepStrictEqual } from "node:util";
import { createPhonicClient } from "@/integrations/phonic/client";
import { createClient } from "@/lib/supabase/server";
import { isInService } from "@/modules/billing/service-state";
import { getConfig } from "@/server/config";
import { createServiceClient } from "@/server/supabase-admin";
import { agentMessage } from "./agent-screen";
import { localDate } from "@/modules/pricing/evaluate";
import { wordingProblems, type WordingProblem } from "./notice";
import { currentFixedLinesSha256, openingOf, type CompileInput } from "./compile";
import { compileForAgent, type PublishDeps, type StoredRelease } from "./releases";
import { providerToolName } from "./tool-names";
import { TRANSFER_TOOL_NAME, validateTransferDestination } from "./transfer";
import { KnowledgeFactsSchema } from "./types";

/**
 * P50: the database and provider wiring for publishing. Reads for the screen go through the member's own client (RLS);
 * the push reads the release with the service role, filtered by the tenant the action already checked.
 */

export interface PublishView {
  /** `agent`: no Phonic agent for this business yet, or it has no tool credential; `key`: the platform has no Phonic key. Both are the platform admin's job. */
  missing: "agent" | "key" | null;
  /** An update started and did not finish (failed, crashed or timed out): no claim is made about what callers hear. `rollback`: the marked release is an older one being restored. */
  unfinished: "publish" | "rollback" | null;
  /** The release callers hear now: its version and when it went out. Null while an update is unfinished. */
  live: { version: number; publishedAt: string } | null;
  /** Published facts differ from what is live (or nothing is live yet and there are published facts). */
  hasChanges: boolean;
  hasKnowledge: boolean;
  /** Q143: the opening the next publish sends (from the approved facts). */
  nextOpening?: string;
  /** Q143: the opening of the published release, only while callers really hear it (no unfinished update, no holding line). */
  liveOpening?: string;
  /** Q131: why the approved facts cannot be sent, in words for the owner. */
  problem?: string;
  canRollBack: boolean;
  /**
   * Live transfer: `live` is the label callers are put through to now, `next` the label a publish would put live, `changed`
   * that these are different numbers, `why` the reason `next` is null. Null while an update is unfinished or nothing is published.
   */
  transfer: { live: string | null; next: string | null; changed: boolean; why: "no_number" | "number_unavailable" | "callback" | null } | null;
}

interface AgentRow {
  id: string;
  publishedVersion: number | null;
  publishingReleaseId: string | null;
  /** Q104: the holding line is answering. */
  held: boolean;
}

export type Ctx =
  | { error?: undefined; agentId: string; agent: AgentRow; knowledgeVersionId: string; compile: CompileInput; destination: { label: string; phone: string } | null }
  | { error: "no_knowledge" | WordingProblem["code"]; agent: AgentRow }
  | { error: "not_connected" | "failed"; agent?: undefined };

/** This business's one active transfer destination (service role, this business only) and every number of ours it must not be: any business's public or forwarding number. Throws when the database cannot be read. */
async function loadDestination(tenantId: string): Promise<{ label: string; phone: string; ours: string[] } | null> {
  const db = createServiceClient();
  const dest = await db.from("transfer_destinations").select("label, phone_e164").eq("tenant_id", tenantId).eq("active", true).maybeSingle();
  if (dest.error) throw new Error("transfer_lookup_failed");
  if (!dest.data) return null;
  const phone = dest.data.phone_e164 as string;
  const clash = await db.from("phone_numbers").select("public_number, forwarding_did").or(`public_number.eq.${phone},forwarding_did.eq.${phone}`);
  if (clash.error) throw new Error("transfer_lookup_failed");
  return { label: dest.data.label as string, phone, ours: clash.data.flatMap((r) => [r.public_number, r.forwarding_did]).filter((n): n is string => typeof n === "string") };
}

/** The compile input for this business from its PUBLISHED facts and its active transfer destination (used only when emergencies are set to transfer). */
export async function compileForTenant(tenantId: string, tenant: { name: string; timezone: string }): Promise<Ctx> {
  const supabase = await createClient();
  const today = localDate(new Date(), tenant.timezone);
  const [agentQ, knowledge, prices] = await Promise.all([
    supabase.from("agents").select("id, published_version, publishing_release_id, service_hold_since").eq("tenant_id", tenantId).eq("provider", "phonic").order("created_at").limit(1).maybeSingle(),
    supabase.from("knowledge_versions").select("id, content, published_at").eq("tenant_id", tenantId).eq("status", "published").maybeSingle(),
    supabase.from("pricing_rules").select("label").eq("tenant_id", tenantId).eq("status", "approved").lte("valid_from", today).or(`valid_to.is.null,valid_to.gte.${today}`).order("label").limit(500),
  ]);
  if (agentQ.error || knowledge.error || prices.error) return { error: "failed" };
  if (!agentQ.data) return { error: "not_connected" };
  const agent: AgentRow = {
    id: agentQ.data.id as string,
    publishedVersion: (agentQ.data.published_version as number | null) ?? null,
    publishingReleaseId: (agentQ.data.publishing_release_id as string | null) ?? null,
    held: Boolean(agentQ.data.service_hold_since),
  };
  const content = knowledge.data ? KnowledgeFactsSchema.safeParse(knowledge.data.content) : null;
  if (!knowledge.data || !content?.success) return { error: "no_knowledge", agent };
  const [problem] = wordingProblems(content.data);
  if (problem) return { error: problem.code, agent };
  const baseUrl = (await getConfig()).APP_BASE_URL;
  if (!baseUrl) return { error: "failed" };
  let dest: Awaited<ReturnType<typeof loadDestination>>;
  try {
    dest = await loadDestination(tenantId);
  } catch {
    return { error: "failed" };
  }
  return {
    agentId: agent.id,
    destination: dest && { label: dest.label, phone: dest.phone },
    agent,
    knowledgeVersionId: knowledge.data.id as string,
    compile: {
      tenant,
      knowledge: content.data,
      publishedAt: knowledge.data.published_at as string,
      translations: [],
      priceLabels: prices.data.map((r) => r.label as string),
      tools: { baseUrl },
      spanishEvalPassed: false,
      transfer: { destination: dest?.phone ?? null, ourNumbers: dest?.ours ?? [], tenantPublicNumbers: [] },
    },
  };
}

export async function loadPublishView(tenantId: string, tenant: { name: string; timezone: string }): Promise<PublishView | null> {
  try {
    const supabase = await createClient();
    const [ctx, key] = await Promise.all([compileForTenant(tenantId, tenant), getConfig().then((c) => Boolean(c.PHONIC_API_KEY))]);
    if (ctx.error === "failed") return null;
    // A refused notice is not missing knowledge: the screen says what is wrong instead.
    const problem = ctx.error === "recording_notice" || ctx.error === "greeting_recording" ? agentMessage(ctx.error) : undefined;
    const hasKnowledge = !ctx.error || problem !== undefined;
    if (!ctx.agent) return { missing: "agent", unfinished: null, live: null, hasChanges: false, hasKnowledge, canRollBack: false, transfer: null };
    const connected = await hasToolCredential(tenantId, ctx.agent.id);
    const missing = !connected ? "agent" : !key ? "key" : null;
    const rels = await supabase
      .from("agent_releases")
      .select("id, status, config, updated_at, fixed_lines_sha256")
      .eq("tenant_id", tenantId)
      .eq("agent_id", ctx.agent.id)
      .in("status", ["published", "superseded"])
      .order("updated_at", { ascending: false })
      .limit(10);
    if (rels.error) return null;
    const marked = ctx.agent.publishingReleaseId;
    const unfinished = marked === null ? null : rels.data.some((r) => r.id === marked && r.status === "superseded") ? "rollback" : "publish";
    const live = rels.data.find((r) => r.status === "published");
    const liveConfig = live?.config as { agent?: unknown; tools?: unknown } | undefined;
    const welcome = (liveConfig?.agent as { welcome_message?: unknown } | undefined)?.welcome_message;
    const liveOpening = !missing && !unfinished && !ctx.agent.held && typeof welcome === "string" ? welcome : undefined;
    let hasChanges = unfinished !== null;
    let transfer: PublishView["transfer"] = null;
    if (!ctx.error && !unfinished) {
      const c = compileForAgent(ctx.compile, ctx.agent.id);
      // Old fixed lines count as a change (Q104: a restore may send such a release), so the owner can publish the current ones.
      hasChanges =
        !liveConfig || live?.fixed_lines_sha256 !== currentFixedLinesSha256() || !isDeepStrictEqual({ agent: c.agent, tools: c.tools }, { agent: liveConfig.agent, tools: liveConfig.tools });
      // The number a transfer tool in a list of tools dials, by this agent's provider name.
      const phoneIn = (tools: unknown): string | null => {
        const t = Array.isArray(tools) ? (tools.find((x) => x?.name === providerToolName(TRANSFER_TOOL_NAME, ctx.agentId)) as { phone_number?: unknown } | undefined) : undefined;
        return typeof t?.phone_number === "string" ? t.phone_number : null;
      };
      const livePhone = phoneIn(liveConfig?.tools);
      const nextPhone = phoneIn(c.tools);
      let liveLabel = livePhone;
      if (livePhone !== null) {
        const row = livePhone === ctx.destination?.phone ? null : await supabase.from("transfer_destinations").select("label").eq("tenant_id", tenantId).eq("phone_e164", livePhone).maybeSingle();
        liveLabel = row === null ? (ctx.destination?.label ?? livePhone) : ((row.data?.label as string | undefined) ?? livePhone);
      }
      transfer = {
        live: liveLabel,
        next: nextPhone && (ctx.destination?.label ?? null),
        changed: livePhone !== nextPhone,
        why: !ctx.destination ? "no_number" : c.compiled.transfer?.rejected ? "number_unavailable" : ctx.compile.knowledge.emergency.escalateTo !== "transfer" ? "callback" : null,
      };
    }
    return {
      missing,
      unfinished,
      live: live && !unfinished ? { version: ctx.agent.publishedVersion ?? 1, publishedAt: live.updated_at as string } : null,
      hasChanges,
      hasKnowledge,
      transfer,
      ...(problem ? { problem } : {}),
      ...(ctx.error ? {} : { nextOpening: openingOf(ctx.compile.knowledge) }),
      ...(liveOpening ? { liveOpening } : {}),
      // After an unfinished publish, Roll back sends the release that is still published again.
      canRollBack: unfinished === "publish" ? live !== undefined : rels.data.some((r) => r.status === "superseded"),
    };
  } catch {
    return null;
  }
}

/** The release row and its agent, for one tenant. Null when it is not this tenant's. */
export async function loadStoredRelease(tenantId: string, releaseId: string): Promise<StoredRelease | null> {
  const { data, error } = await createServiceClient()
    .from("agent_releases")
    .select("id, tenant_id, agent_id, status, config, fixed_lines_sha256, agents!inner(provider_agent_id)")
    .eq("tenant_id", tenantId)
    .eq("id", releaseId)
    .maybeSingle();
  if (error || !data) return null;
  const agent = (Array.isArray(data.agents) ? data.agents[0] : data.agents) as { provider_agent_id: string } | undefined;
  if (!agent) return null;
  return {
    id: data.id as string,
    tenantId: data.tenant_id as string,
    agentId: data.agent_id as string,
    status: data.status as string,
    config: data.config,
    fixedLinesSha256: data.fixed_lines_sha256 as string,
    providerAgentId: agent.provider_agent_id,
  };
}

/** True when the agent is active and has a non-revoked tool credential row (a switched-off agent's tools are refused). Tenant-scoped, service role, selects no hash. A database error throws (the caller says "could not be loaded", never "not connected"). */
export async function hasToolCredential(tenantId: string, agentId: string): Promise<boolean> {
  const db = createServiceClient();
  const agent = await db.from("agents").select("status").eq("tenant_id", tenantId).eq("id", agentId).maybeSingle();
  if (agent.error) throw new Error("credential_lookup_failed");
  if (agent.data?.status !== "active") return false;
  const { data, error } = await db
    .from("tool_credentials")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("agent_id", agentId)
    .eq("revoked", false)
    .limit(1);
  if (error) throw new Error("credential_lookup_failed");
  return data.length > 0;
}

/**
 * The push dependencies. Publishing never handles the tool secret: P51's connect step mints it, writes it into this business's
 * own tools and stores its hash. Publish only needs that credential to be live.
 */
export async function publishDeps(): Promise<PublishDeps | null> {
  const baseUrl = (await getConfig()).APP_BASE_URL;
  if (!baseUrl) return null;
  return {
    service: createServiceClient(),
    // 8 s a call keeps the worst case (about 20 calls) inside the 300 s lease.
    phonic: createPhonicClient({ timeoutMs: 8000 }),
    load: loadStoredRelease,
    toolsBaseUrl: baseUrl.replace(/\/+$/, ""),
    async transferDestination(tenantId) {
      const d = await loadDestination(tenantId);
      return d && validateTransferDestination(d.phone, d.ours, []).ok ? d.phone : null;
    },
    hasToolCredential,
    inService: (tenantId) => isInService(createServiceClient(), tenantId),
  };
}
