import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PhonicClient, PhonicConversation } from "@/integrations/phonic/client";
import { normalizePhonicEvent } from "@/integrations/phonic/normalize";
import { RECONCILED_EVENT_TYPE, buildReconciledPayload } from "@/integrations/phonic/reconciled";
import { HOLDING_GREETING } from "@/modules/receptionist/holding-lines";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { holdCallIfOutOfService, queuePhonicDelete, tellRefusal } from "./held";
import { scrubSecrets } from "./ingest";
import { refusalSource, type RefusalSource } from "./refusal-words";

/**
 * Phonic reconciliation (ADR-005): finds conversations the webhook never delivered and stores them in the one queue
 * (lane `reconcile`) as `conversation.reconciled` rows, which `process.ts` applies like any call event.
 *
 *  - One run at a time (lease `reconcile`), so two overlapping runs cannot both walk the cursor.
 *  - Per Phonic project, 15 minute slices of `started_at` (read once the slice is over), each read with 2 minutes of
 *    overlap on the early side. The first slice starts at deploy time: no history backfill.
 *  - The cursor (slice start plus the page cursor inside the slice) moves only after every page was read; a slice
 *    larger than the per-run budget finishes over several runs instead of re-reading page 1.
 *  - Never the webhook's own dedupe key (`reconcile.ended:<id>`): a late real `conversation.ended` is still stored and
 *    fills what we did not have. Insert-if-absent only, so nothing here revives a dead row.
 *  - A conversation not settled yet (not ended, or ended under 15 minutes ago) is parked as a lane `job` recheck row.
 *  - A repair pass looks once at calls that never got a full snapshot.
 *  - Phonic writes the summary shortly after hang-up (Q176): a call we hold without one gets it from a later reading.
 *  - A refusal of the recording that only a later reading shows is saved on the call we hold (Q177).
 *
 * Twilio is LATER (no verified Calls list contract). Nothing here proves a call was not lost before Phonic saw it.
 */

export const LEASE_NAME = "reconcile";
export const SLICE_MS = 15 * 60_000;
export const OVERLAP_MS = 2 * 60_000;
/** An ended call is trusted after this long (L-020: no lookup inside the settle window). */
export const SETTLE_MS = 15 * 60_000;
export const INSERT_BUDGET = 25;
export const REPAIR_LIMIT = 20;
export const REPAIR_KEY_PREFIX = "reconcile.repair:";
export const ENDED_KEY_PREFIX = "reconcile.ended:";
export const RECHECK_KEY_PREFIX = "reconcile.recheck:";
export const RECHECK_EVENT_TYPE = "reconcile.recheck";
const MAX_PAGES_PER_RUN = 5;
const RECHECK_BATCH = 10;
const RECHECK_FIRST_DELAY_SECONDS = 5 * 60;
const LEASE_SECONDS = 120;
const OVERALL_MS = 50_000;

export interface SyncState {
  /** Start of the slice being read. */
  sliceStart: Date | null;
  /** End of the last slice that was read completely. */
  cursorAt: Date | null;
  /** Phonic `next_cursor` inside the slice being read. */
  pageCursor: string | null;
  /** Has this slice's listing shown a conversation of the project yet (across runs)? */
  sliceMatched?: boolean;
  lastRunAt: Date | null;
}

export interface QueueRow {
  dedupeKey: string;
  eventType: string;
  payload: Record<string, unknown>;
  lane: "reconcile" | "job";
  delaySeconds?: number;
}

export interface RecheckJob {
  id: number;
  claimToken: string;
  conversationId: string;
}

/** What reconciliation needs from our own database. `supabaseReconcileStore` is the real one. */
export interface ReconcileStore {
  acquireLease(seconds: number): Promise<string | null>;
  releaseLease(token: string): Promise<void>;
  /** Active agents only. `projectName` is what the list call sends as `project` (Phonic's parameter is a name); null sends the id. */
  mappedAgents(): Promise<Array<{ projectId: string; projectName?: string | null; providerAgentId: string }>>;
  getState(projectId: string): Promise<SyncState | null>;
  saveState(projectId: string, state: SyncState, result: string, unmapped?: number): Promise<void>;
  /**
   * One call we already hold for this project's agents that started in the window, or null (a sanity check on a listing).
   * Not one Phonic has deleted for us (Q178): it may be missing from the listing while GET still answers for it.
   */
  heldInSlice(projectId: string, from: Date, to: Date): Promise<string | null>;
  /**
   * True when there is nothing to store: we hold it, it was deleted, or it is an out of service business's holding-line call
   * (Q104: counted). `read` is what the listed conversation shows, for a deleted one (Q135).
   */
  hasFullCall(conversationId: string, providerAgentId?: string, greeting?: string | null, read?: { refused: RefusalSource | null; settled: boolean }): Promise<boolean>;
  /** Stores the summary only on this agent's business's call that has none, is not refused and is not deleted. */
  fillSummary(conversationId: string, providerAgentId: string, summary: string): Promise<void>;
  /** Q177: saves the refusal on this agent's business's call that is not marked refused and not deleted. Throws when it could not. */
  saveRefusal(conversationId: string, providerAgentId: string, source: RefusalSource): Promise<void>;
  enqueueIfAbsent(row: QueueRow): Promise<"inserted" | "exists">;
  claimRechecks(limit: number, leaseSeconds: number): Promise<RecheckJob[]>;
  settleRecheck(job: RecheckJob, outcome: { done: true } | { done: false; error: string; permanent?: boolean }): Promise<void>;
  repairCandidates(limit: number): Promise<string[]>;
}

export interface ReconcileResult {
  skipped: boolean;
  projects: number;
  /** Queue rows written this run (reconcile rows and recheck rows): the budgeted count. */
  inserted: number;
  parked: number;
  alreadyHave: number;
  /** Items whose agent we do not map (or whose project differs): skipped, never stored. */
  unmapped: number;
  rechecked: number;
  repaired: number;
  errors: number;
  /** True when the run stopped at a budget with work left. */
  leftOver: boolean;
}

export interface ReconcileOptions {
  now?: () => Date;
  insertBudget?: number;
  repairLimit?: number;
  overallMs?: number;
  leaseSeconds?: number;
}

export interface ReconcileDeps {
  store: ReconcileStore;
  phonic: PhonicClient;
}

function isSettled(conversation: PhonicConversation, now: Date): boolean {
  if (!conversation.ended_at) return false;
  const ended = Date.parse(conversation.ended_at);
  return Number.isFinite(ended) && now.getTime() - ended >= SETTLE_MS;
}

function settleDelaySeconds(conversation: PhonicConversation, now: Date): number {
  const ended = conversation.ended_at ? Date.parse(conversation.ended_at) : NaN;
  if (!Number.isFinite(ended)) return RECHECK_FIRST_DELAY_SECONDS;
  return Math.max(Math.ceil((ended + SETTLE_MS - now.getTime()) / 1000), 0);
}

export async function runReconcile(deps: ReconcileDeps, options: ReconcileOptions = {}): Promise<ReconcileResult> {
  const clock = options.now ?? (() => new Date());
  const startedAt = clock().getTime();
  const overallMs = options.overallMs ?? OVERALL_MS;
  const result: ReconcileResult = {
    skipped: false,
    projects: 0,
    inserted: 0,
    parked: 0,
    alreadyHave: 0,
    unmapped: 0,
    rechecked: 0,
    repaired: 0,
    errors: 0,
    leftOver: false,
  };
  const { store, phonic } = deps;

  const lease = await store.acquireLease(options.leaseSeconds ?? LEASE_SECONDS);
  if (!lease) {
    result.skipped = true;
    return result;
  }
  try {
    const budget = { left: options.insertBudget ?? INSERT_BUDGET };
    const outOfTime = () => clock().getTime() - startedAt > overallMs;

    let agents: Array<{ projectId: string; projectName?: string | null; providerAgentId: string }>;
    try {
      agents = await store.mappedAgents();
    } catch {
      result.errors += 1;
      return result;
    }
    const byProject = new Map<string, Set<string>>();
    const nameOf = new Map<string, string>();
    for (const a of agents) {
      if (a.projectName) nameOf.set(a.projectId, a.projectName);
      const set = byProject.get(a.projectId) ?? new Set<string>();
      set.add(a.providerAgentId);
      byProject.set(a.projectId, set);
    }
    const isMapped = (agentId: string | undefined, projectId: string | undefined) =>
      Boolean(agentId && projectId && byProject.get(projectId)?.has(agentId));

    async function park(conversation: PhonicConversation, now: Date): Promise<void> {
      const parked = await store.enqueueIfAbsent({
        dedupeKey: `${RECHECK_KEY_PREFIX}${conversation.id}`,
        eventType: RECHECK_EVENT_TYPE,
        payload: { conversation_id: conversation.id },
        lane: "job",
        delaySeconds: settleDelaySeconds(conversation, now),
      });
      if (parked === "inserted") {
        result.parked += 1;
        result.inserted += 1;
        budget.left -= 1;
      }
    }

    /** Writes one conversation as a `conversation.reconciled` row if it is settled, else parks a recheck. */
    async function place(conversation: PhonicConversation, now: Date, pass: "recheck" | "listing"): Promise<void> {
      if (!isMapped(conversation.agent?.id, conversation.project?.id)) {
        result.unmapped += 1;
        return;
      }
      const read = {
        refused: refusalSource(normalizePhonicEvent({ ...buildReconciledPayload(conversation), event_type: "conversation.ended" })),
        settled: isSettled(conversation, now),
      };
      if (await store.hasFullCall(conversation.id, conversation.agent?.id, conversation.welcome_message, read)) {
        result.alreadyHave += 1;
        if (read.refused) {
          try {
            await store.saveRefusal(conversation.id, conversation.agent!.id, read.refused);
          } catch (error) {
            if (pass === "recheck") throw error; // its own row is retried
            // A recheck retries it, so one call never holds up the listing for every business of the project.
            result.errors += 1;
            await park(conversation, now);
          }
          return;
        }
        const summary = conversation.summary?.trim();
        // Q137: a holding-line call is kept without one.
        if (summary && conversation.welcome_message !== HOLDING_GREETING) await store.fillSummary(conversation.id, conversation.agent!.id, summary);
        // A slice is read once: better words (a late no, Q177) or a summary are read again, once, when the call has settled.
        if (!read.settled) await park(conversation, now);
        return;
      }
      if (!read.settled) {
        await park(conversation, now);
        return;
      }
      const outcome = await store.enqueueIfAbsent({
        dedupeKey: `${ENDED_KEY_PREFIX}${conversation.id}`,
        eventType: RECONCILED_EVENT_TYPE,
        payload: buildReconciledPayload(conversation),
        lane: "reconcile",
      });
      if (outcome === "inserted") {
        result.inserted += 1;
        budget.left -= 1;
      }
    }

    // 1. Conversations parked earlier as "not settled yet".
    // Claimed one at a time, so a run that runs out of time never holds rows it did not look at.
    for (let n = 0; n < RECHECK_BATCH && budget.left > 0 && !outOfTime(); n += 1) {
      const [job] = await store.claimRechecks(1, LEASE_SECONDS).catch(() => {
        result.errors += 1;
        return [] as RecheckJob[];
      });
      if (!job) break;
      result.rechecked += 1;
      const got = await phonic.getConversation(job.conversationId);
      if (!got.ok) {
        const gone = got.reason === "not_found";
        await store.settleRecheck(job, gone ? { done: true } : { done: false, error: got.reason });
        if (!gone) result.errors += 1;
        continue;
      }
      if (!isSettled(got.data, clock())) {
        await store.settleRecheck(job, { done: false, error: "not_settled" });
        continue;
      }
      try {
        await place(got.data, clock(), "recheck");
        await store.settleRecheck(job, { done: true });
      } catch {
        result.errors += 1;
        await store.settleRecheck(job, { done: false, error: "enqueue_failed" });
      }
    }

    // 2. The listing, per project, least recently run first.
    const projectIds = [...byProject.keys()];
    const states = new Map<string, SyncState | null>();
    for (const id of [...projectIds]) {
      try {
        states.set(id, await store.getState(id));
      } catch {
        // Without the saved cursor we must not guess one (a fresh start would skip the past): leave this project alone.
        result.errors += 1;
        projectIds.splice(projectIds.indexOf(id), 1);
      }
    }
    projectIds.sort((a, b) => (states.get(a)?.lastRunAt?.getTime() ?? 0) - (states.get(b)?.lastRunAt?.getTime() ?? 0));
    result.projects = projectIds.length;

    async function readProject(projectId: string): Promise<void> {
      const now = clock();
      const prior = states.get(projectId) ?? null;
      if (!prior?.sliceStart) {
        // First run for this project: start at deploy time, read nothing from the past.
        await store.saveState(projectId, { sliceStart: now, cursorAt: now, pageCursor: null, sliceMatched: false, lastRunAt: now }, "initialised", 0);
        return;
      }
      let sliceStart = prior.sliceStart;
      let cursorAt = prior.cursorAt;
      let pageCursor = prior.pageCursor;
      let lastResult = "ok";
      let pages = 0;
      // Did this slice's listing show any conversation of this project? (Saved with the cursor, so earlier runs count.)
      let matched = prior.sliceMatched ?? false;
      const unmappedBefore = result.unmapped;
      const save = () =>
        store.saveState(
          projectId,
          { sliceStart, cursorAt, pageCursor, sliceMatched: matched, lastRunAt: clock() },
          lastResult,
          result.unmapped - unmappedBefore,
        );

      while (budget.left > 0 && pages < MAX_PAGES_PER_RUN && !outOfTime()) {
        const sliceEnd = new Date(sliceStart.getTime() + SLICE_MS);
        if (sliceEnd.getTime() > clock().getTime()) break; // the slice is still open: read it once it is over
        pages += 1;
        const page = await phonic.listConversations({
          project: nameOf.get(projectId) ?? projectId,
          startedAtMin: new Date(sliceStart.getTime() - OVERLAP_MS),
          startedAtMax: sliceEnd,
          after: pageCursor,
          limit: budget.left,
        });
        if (!page.ok) {
          lastResult = page.reason;
          result.errors += 1;
          break;
        }
        try {
          for (const conversation of page.data.conversations) {
            if (conversation.project?.id === projectId) matched = true;
            await place(conversation, clock(), "listing");
          }
        } catch {
          // Part of the page may be stored; the keys make a second read of it harmless. The cursor stays.
          lastResult = "enqueue_failed";
          result.errors += 1;
          break;
        }
        if (page.data.nextCursor) {
          pageCursor = page.data.nextCursor;
        } else {
          // A listing that ignores the project (an empty page, or another project's) must not close a slice in which
          // we hold calls of this project: those calls prove the listing missed something.
          let heldId: string | null = null;
          if (!matched) {
            try {
              heldId = await store.heldInSlice(projectId, new Date(sliceStart.getTime() - OVERLAP_MS), sliceEnd);
            } catch {
              // Cannot tell whether the listing missed something: fail closed, keep the slice open.
              lastResult = "held_check_failed";
              result.errors += 1;
              break;
            }
          }
          if (heldId) {
            // Does Phonic still have the call we hold? If not (deleted there), it proves nothing about the listing.
            const probe = await phonic.getConversation(heldId);
            if (probe.ok || probe.reason !== "not_found") {
              lastResult = "listing_mismatch";
              result.errors += 1;
              break;
            }
            lastResult = "listing_mismatch_gone";
          }
          matched = false;
          cursorAt = sliceEnd;
          sliceStart = sliceEnd;
          pageCursor = null;
        }
        await save();
      }
      if (pages === 0 || lastResult !== "ok") {
        await save();
      }
      if (budget.left <= 0 || pages >= MAX_PAGES_PER_RUN) result.leftOver = true;
    }

    for (const projectId of projectIds) {
      try {
        await readProject(projectId);
      } catch {
        result.errors += 1; // a stored-state failure: the next run starts from the saved cursor
      }
    }


    // 3. Repair pass: calls that never got a full snapshot get one more look, once each.
    if (!outOfTime()) {
      const ids = await store.repairCandidates(options.repairLimit ?? REPAIR_LIMIT).catch(() => {
        result.errors += 1;
        return [] as string[];
      });
      for (const id of ids) {
        if (outOfTime()) {
          result.leftOver = true;
          break;
        }
        const got = await phonic.getConversation(id);
        if (!got.ok && got.reason !== "not_found") {
          result.errors += 1;
          continue; // a transient failure: the next run looks again
        }
        // A conversation Phonic no longer has is marked as looked at (the row dies as unreadable), so it is not asked for again.
        const payload = got.ok ? buildReconciledPayload(got.data) : { event_type: RECONCILED_EVENT_TYPE, gone: true };
        try {
          await store.enqueueIfAbsent({ dedupeKey: `${REPAIR_KEY_PREFIX}${id}`, eventType: RECONCILED_EVENT_TYPE, payload, lane: "reconcile" });
          result.repaired += 1;
        } catch {
          result.errors += 1;
        }
      }
    }
    return result;
  } finally {
    await store.releaseLease(lease).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- the real store

function asDate(value: unknown): Date | null {
  return typeof value === "string" ? new Date(value) : null;
}

export function supabaseReconcileStore(db: SupabaseClient): ReconcileStore {
  const scope = (projectId: string) => `conversations:${projectId}`;
  async function tenantOfAgent(providerAgentId: string): Promise<string | null> {
    const { data, error } = await db.from("agents").select("tenant_id").eq("provider", "phonic").eq("provider_agent_id", providerAgentId).maybeSingle();
    if (error) throw new Error("agents_lookup_failed");
    return (data?.tenant_id as string | undefined) ?? null;
  }
  return {
    async acquireLease(seconds) {
      const { data, error } = await db.rpc("job_lease_acquire_service", { p_name: LEASE_NAME, p_seconds: seconds });
      return error || typeof data !== "string" ? null : data;
    },
    async releaseLease(token) {
      await db.rpc("job_lease_release_service", { p_name: LEASE_NAME, p_token: token });
    },
    async mappedAgents() {
      const { data, error } = await db
        .from("agents")
        .select("provider_project_id, provider_project_name, provider_agent_id")
        .eq("provider", "phonic")
        .eq("status", "active");
      if (error) throw new Error("agents_lookup_failed");
      return (data ?? []).map((a) => ({ projectId: String(a.provider_project_id), projectName: (a.provider_project_name as string | null) ?? null, providerAgentId: String(a.provider_agent_id) }));
    },
    async getState(projectId) {
      const { data, error } = await db
        .from("provider_sync_state")
        .select("cursor_at, slice_start, page_cursor, slice_matched, last_run_at")
        .eq("provider", "phonic")
        .eq("scope", scope(projectId))
        .maybeSingle();
      if (error) throw new Error("state_lookup_failed");
      if (!data) return null;
      return {
        sliceStart: asDate(data.slice_start),
        cursorAt: asDate(data.cursor_at),
        pageCursor: (data.page_cursor as string | null) ?? null,
        sliceMatched: Boolean(data.slice_matched),
        lastRunAt: asDate(data.last_run_at),
      };
    },
    async heldInSlice(projectId, from, to) {
      const { data: agents, error: agentError } = await db.from("agents").select("id").eq("provider", "phonic").eq("provider_project_id", projectId);
      if (agentError) throw new Error("agents_lookup_failed");
      const ids = (agents ?? []).map((a) => a.id as string);
      if (ids.length === 0) return null;
      const { data: held, error } = await db
        .from("calls")
        .select("provider_conversation_id")
        .in("agent_id", ids)
        .gte("started_at", from.toISOString())
        .lte("started_at", to.toISOString())
        .limit(50);
      if (error) throw new Error("call_count_failed");
      const forgetKeys = (held ?? []).map((c) => `recording.forget:${c.provider_conversation_id}`);
      if (forgetKeys.length === 0) return null;
      const { data: deleted, error: deletedError } = await db.from("webhook_inbox").select("dedupe_key").eq("provider", "phonic").eq("state", "processed").in("dedupe_key", forgetKeys);
      if (deletedError) throw new Error("deleted_lookup_failed");
      const left = forgetKeys.find((key) => !deleted?.some((d) => d.dedupe_key === key));
      return left?.slice("recording.forget:".length) ?? null;
    },
    async saveState(projectId, state, result, unmapped) {
      const { error } = await db.from("provider_sync_state").upsert(
        {
          provider: "phonic",
          scope: scope(projectId),
          slice_start: state.sliceStart?.toISOString() ?? null,
          cursor_at: state.cursorAt?.toISOString() ?? null,
          page_cursor: state.pageCursor,
          slice_matched: state.sliceMatched ?? false,
          last_run_at: state.lastRunAt?.toISOString() ?? null,
          last_result: result,
          ...(unmapped === undefined ? {} : { last_unmapped: unmapped }),
        },
        { onConflict: "provider,scope" },
      );
      if (error) throw new Error("state_save_failed");
    },
    async hasFullCall(conversationId, providerAgentId, greeting, read) {
      // A conversation deleted on request counts as held: nothing of it is queued or stored again.
      const { data: gone, error: goneError } = await db
        .from("deleted_conversations")
        .select("tenant_id")
        .eq("provider", "phonic")
        .eq("provider_conversation_id", conversationId)
        .maybeSingle();
      if (goneError) throw new Error("call_lookup_failed");
      if (gone) {
        // Q135: the no may still come while the call is not settled, so that one is read again (its id is parked).
        if (!read?.refused) return read?.settled ?? true;
        // With no webhook this is the only reading of the no: Phonic's copy goes, when the business that deleted it is the agent's.
        const { data: agent, error: agentError } = await db.from("agents").select("tenant_id").eq("provider", "phonic").eq("provider_agent_id", providerAgentId ?? "").maybeSingle();
        if (agentError) throw new Error("agents_lookup_failed");
        if (agent?.tenant_id === gone.tenant_id) await queuePhonicDelete(db, gone.tenant_id as string, conversationId, read.refused);
        return true;
      }
      const { data, error } = await db
        .from("calls")
        .select("id")
        .eq("provider", "phonic")
        .eq("provider_conversation_id", conversationId)
        .eq("has_full_snapshot", true)
        .maybeSingle();
      if (error) throw new Error("call_lookup_failed");
      return Boolean(data) || holdCallIfOutOfService(db, { conversationId, providerAgentId, greeting });
    },
    async fillSummary(conversationId, providerAgentId, summary) {
      const tenantId = await tenantOfAgent(providerAgentId);
      if (!tenantId) return;
      // One statement, so a refusal or a delete that lands first wins (the calls_keep_refusal trigger backs it up).
      const { error } = await db
        .from("calls")
        .update({ summary: scrubSecrets(summary) as string })
        .eq("tenant_id", tenantId)
        .eq("provider", "phonic")
        .eq("provider_conversation_id", conversationId)
        .is("summary", null)
        .neq("consent_state", "refused")
        .neq("recording_state", "deleted");
      if (error) throw new Error("summary_save_failed");
    },
    async saveRefusal(conversationId, providerAgentId, source) {
      const tenantId = await tenantOfAgent(providerAgentId);
      if (!tenantId) return;
      // No row (held, deleted) and the blank row of a deleted call are left alone.
      const { data: call, error } = await db
        .from("calls")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("provider", "phonic")
        .eq("provider_conversation_id", conversationId)
        .neq("consent_state", "refused")
        .neq("recording_state", "deleted")
        .maybeSingle();
      if (error) throw new Error("call_lookup_failed");
      if (!call) return;
      const { error: refuseError } = await db.rpc(SERVICE_RPC.recordingRefuse, { p_tenant_id: tenantId, p_conversation_id: conversationId, p_source: source });
      // Q135: deleted since the look above. Nothing is stored; Phonic's copy goes.
      if (refuseError?.code === "P0005") return queuePhonicDelete(db, tenantId, conversationId, source);
      if (refuseError) {
        // A recheck that runs out of tries is dropped without a word, so staff are told now (once per conversation).
        await tellRefusal(db, tenantId, conversationId);
        throw new Error("recording_refuse_failed");
      }
    },
    async enqueueIfAbsent(row) {
      const { data, error } = await db.rpc("inbox_enqueue_if_absent", {
        p_provider: "phonic",
        p_dedupe_key: row.dedupeKey,
        p_delivery_id: null,
        p_event_type: row.eventType,
        p_payload: scrubSecrets(row.payload) as Record<string, unknown>,
        p_lane: row.lane,
        p_delay_seconds: row.delaySeconds ?? 0,
      });
      if (error) throw new Error("enqueue_failed");
      return data === "inserted" ? "inserted" : "exists";
    },
    async claimRechecks(limit, leaseSeconds) {
      if (limit <= 0) return [];
      const { data, error } = await db.rpc("inbox_claim", {
        p_batch: limit,
        p_lease_seconds: leaseSeconds,
        p_lane: "job",
        p_event_type: RECHECK_EVENT_TYPE,
      });
      if (error) throw new Error("claim_failed");
      const rows = (data ?? []) as Array<{ id: number; claim_token: string; dedupe_key: string }>;
      return rows.map((r) => ({ id: r.id, claimToken: r.claim_token, conversationId: r.dedupe_key.slice(RECHECK_KEY_PREFIX.length) }));
    },
    async settleRecheck(job, outcome) {
      if (outcome.done) {
        await db.rpc("inbox_complete", { p_id: job.id, p_tenant_id: null, p_claim_token: job.claimToken });
      } else {
        await db.rpc("inbox_fail", { p_id: job.id, p_error: outcome.error, p_permanent: outcome.permanent ?? false, p_claim_token: job.claimToken });
      }
    },
    async repairCandidates(limit) {
      const { data, error } = await db.rpc("reconcile_repair_candidates_service", { p_limit: limit });
      if (error) throw new Error("repair_lookup_failed");
      return ((data ?? []) as Array<{ provider_conversation_id: string }>).map((r) => r.provider_conversation_id);
    },
  };
}
