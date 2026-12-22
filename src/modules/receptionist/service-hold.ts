import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PhonicWriter } from "@/integrations/phonic/client";
import { createLapsedServiceStore } from "@/modules/billing/lapsed-service";
import type { BillingNotifier } from "@/modules/billing/notifier";
import { getActivePlan } from "@/modules/billing/plan";
import { readServiceState, type ServiceState } from "@/modules/billing/service-state";
import { HOLDING_GREETING, HOLDING_PROMPT } from "./holding-lines";
import type { ReleaseDb, ReleaseResult } from "./releases";
import { SERVICE_RPC } from "./types";

/**
 * Q104: keeps each live agent in step with "in service" (billing/service-state.ts). Run by the billing job, so it retries
 * every 15 minutes until it has worked.
 *  - Out of service: the agent gets the holding greeting and prompt with no tools. The agent is READ first and after
 *    the write, so a replay writes nothing, and a change made since (a publish that slipped through) is put back.
 *  - Back in service: the published release is sent again through the publish code; an agent never published keeps the
 *    holding line (the same one the connect step writes).
 *  - `agents.service_hold_since` is written before the first provider write and cleared only after a restore worked.
 *  - A state that cannot be read changes nothing either way (counted). Every failed switch or restore alerts staff.
 * The phone number is never released here: staff do that by hand (docs/09-operations.md).
 */

const LEASE_SECONDS = 120;
/** No agent is started after this long: the route has 300 s and one agent can take several 8 s provider calls. */
const BUDGET_MS = 150_000;

export interface HoldAgent {
  tenantId: string;
  agentId: string;
  providerAgentId: string;
}

export interface ServiceHoldStore {
  /** Suspended or lapsed businesses (the list the staff alert uses). */
  outOfServiceTenants(): Promise<string[]>;
  /** Connected (active) agents of these businesses. */
  activeAgents(tenantIds: string[]): Promise<HoldAgent[]>;
  /** Every agent whose hold mark is set. */
  heldAgents(): Promise<HoldAgent[]>;
  state(tenantId: string): Promise<ServiceState>;
  /** Sets or clears the mark; returns when the hold began (null when cleared). Throws on failure. */
  mark(tenantId: string, agentId: string, held: boolean): Promise<string | null>;
  publishedReleaseId(tenantId: string, agentId: string): Promise<string | null>;
}

export interface ServiceHoldDeps {
  store: ServiceHoldStore;
  phonic: PhonicWriter;
  /** Service-role client for the per-agent publish lease. */
  lease: ReleaseDb;
  /** Sends the published release again (publishRelease with resend). */
  republish(tenantId: string, releaseId: string): Promise<ReleaseResult<unknown>>;
  notifier: BillingNotifier;
  now(): Date;
}

export interface ServiceHoldSummary {
  switched: number;
  restored: number;
  failed: number;
  /** A state could not be read: nothing was changed for that business. */
  unknown: number;
  /** Left for the next run (time budget, or a publish holds the agent). */
  deferred: number;
}

/** Writes the holding line unless the agent already has it. True when it wrote. */
async function hold(deps: ServiceHoldDeps, agentId: string): Promise<boolean> {
  const matches = async () => {
    const r = await deps.phonic.getAgent(agentId);
    if (!r.ok) throw new Error("agent_read_failed");
    const a = r.data;
    return a.welcome_message === HOLDING_GREETING && a.system_prompt === HOLDING_PROMPT && a.tools.length === 0 && (a.generateWelcomeMessage ?? false) === false;
  };
  if (await matches()) return false;
  const patched = await deps.phonic.updateAgent(agentId, { generate_welcome_message: false, welcome_message: HOLDING_GREETING, system_prompt: HOLDING_PROMPT, tools: [] });
  if (!patched.ok) throw new Error("agent_write_failed");
  if (!(await matches())) throw new Error("agent_mismatch");
  return true;
}

/** Runs `fn` under the publish lease, so a switch and a publish never write the same agent at once. False: the lease is taken. */
async function leased(deps: ServiceHoldDeps, agentId: string, fn: () => Promise<void>): Promise<boolean> {
  const name = `agent-publish:${agentId}`;
  const lease = await deps.lease.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: name, p_seconds: LEASE_SECONDS });
  if (lease.error) throw new Error("lease_failed");
  if (typeof lease.data !== "string") return false;
  try {
    await fn();
    return true;
  } finally {
    await deps.lease.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: name, p_token: lease.data });
  }
}

export async function runServiceHold(deps: ServiceHoldDeps): Promise<ServiceHoldSummary> {
  const summary: ServiceHoldSummary = { switched: 0, restored: 0, failed: 0, unknown: 0, deferred: 0 };
  const startedAt = deps.now().getTime();
  const overBudget = () => deps.now().getTime() - startedAt > BUDGET_MS;
  /** A key may end with a fixed reason code, which the staff email turns into what to say. */
  const alert = (tenantId: string, what: "hold" | "restore", reason?: string) =>
    deps.notifier.notify({
      kind: "service_switch_failed",
      tenantId,
      subjectId: null,
      dedupeKey: `service_switch_failed:${what}:${tenantId}:${deps.now().toISOString().slice(0, 10)}${reason ? `:${reason}` : ""}`,
    });

  // Restores first: a paying business never waits behind the others, nor on the out of service list being readable.
  for (const agent of await deps.store.heldAgents()) {
    if (overBudget()) {
      summary.deferred += 1;
      continue;
    }
    let reason = "unexpected";
    try {
      const state = await deps.store.state(agent.tenantId);
      if (state === "unknown") summary.unknown += 1;
      if (state !== "in_service") continue;
      const releaseId = await deps.store.publishedReleaseId(agent.tenantId, agent.agentId);
      if (releaseId) {
        const sent = await deps.republish(agent.tenantId, releaseId);
        // Nothing to alert, the next run sorts it out: another publish holds the agent or replaced this release, or the business
        // lapsed again meanwhile (publishRelease looks under the lease). The mark stays.
        if (!sent.ok && ["publish_in_progress", "not_publishable", "not_in_service"].includes(sent.reason)) {
          summary.deferred += 1;
          continue;
        }
        if (!sent.ok) {
          reason = sent.reason;
          throw new Error("restore_refused");
        }
      } else {
        let published = false;
        const ran = await leased(deps, agent.agentId, async () => {
          // Read again under the lease: the owner's first publish may have just gone out.
          published = (await deps.store.publishedReleaseId(agent.tenantId, agent.agentId)) !== null;
          if (!published) await hold(deps, agent.providerAgentId);
        });
        if (!ran || published) {
          summary.deferred += 1;
          continue;
        }
      }
      await deps.store.mark(agent.tenantId, agent.agentId, false);
      summary.restored += 1;
    } catch {
      summary.failed += 1;
      await alert(agent.tenantId, "restore", reason);
    }
  }

  for (const agent of await deps.store.activeAgents(await deps.store.outOfServiceTenants())) {
    if (overBudget()) {
      summary.deferred += 1;
      continue;
    }
    try {
      const ran = await leased(deps, agent.agentId, async () => {
        // Read again under the lease: the business may have paid since the list was made (L-017).
        const state = await deps.store.state(agent.tenantId);
        if (state === "unknown") summary.unknown += 1;
        if (state === "unknown" || state === "in_service") return;
        const since = await deps.store.mark(agent.tenantId, agent.agentId, true);
        // Before the provider write, so staff hear of the business even when the switch fails (L-094). One per spell.
        await deps.notifier.notify({ kind: "service_held", tenantId: agent.tenantId, subjectId: null, dedupeKey: `service_held:${agent.tenantId}:${since}` });
        if (await hold(deps, agent.providerAgentId)) summary.switched += 1;
      });
      if (!ran) summary.deferred += 1;
    } catch (e) {
      summary.failed += 1;
      // Only these two say the agent was read off the holding line and could not be put on it.
      const switchFailed = e instanceof Error && (e.message === "agent_write_failed" || e.message === "agent_mismatch");
      await alert(agent.tenantId, "hold", switchFailed ? undefined : "unchecked");
    }
  }
  return summary;
}

type AgentRecord = { id: string; tenant_id: string; provider_agent_id: string };
const toAgent = (a: AgentRecord): HoldAgent => ({ tenantId: a.tenant_id, agentId: a.id, providerAgentId: a.provider_agent_id });

export function createServiceHoldStore(db: SupabaseClient, now: Date): ServiceHoldStore {
  const agents = () => db.from("agents").select("id, tenant_id, provider_agent_id").eq("provider", "phonic");
  return {
    async outOfServiceTenants() {
      // A capped read is counted by the staff alert step, which makes the same read.
      const { businesses } = await createLapsedServiceStore(db).listLapsed((await getActivePlan(db)).graceDays, now);
      return businesses.map((b) => b.tenantId);
    },
    async activeAgents(tenantIds) {
      if (tenantIds.length === 0) return [];
      const { data, error } = await agents().eq("status", "active").in("tenant_id", tenantIds);
      if (error) throw new Error("agents_lookup_failed");
      return ((data ?? []) as AgentRecord[]).map(toAgent);
    },
    async heldAgents() {
      const { data, error } = await agents().not("service_hold_since", "is", null).limit(500);
      if (error) throw new Error("agents_lookup_failed");
      return ((data ?? []) as AgentRecord[]).map(toAgent);
    },
    state: (tenantId) => readServiceState(db, tenantId, now),
    async mark(tenantId, agentId, held) {
      const { data, error } = await db.rpc("agent_service_hold_service", { p_tenant_id: tenantId, p_agent_id: agentId, p_held: held });
      if (error) throw new Error("hold_mark_failed");
      return (data as string | null) ?? null;
    },
    async publishedReleaseId(tenantId, agentId) {
      const { data, error } = await db.from("agent_releases").select("id").eq("tenant_id", tenantId).eq("agent_id", agentId).eq("status", "published").maybeSingle();
      if (error) throw new Error("release_lookup_failed");
      return (data?.id as string | undefined) ?? null;
    },
  };
}
