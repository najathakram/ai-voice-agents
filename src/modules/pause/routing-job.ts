import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { RoutingApplyResult, RoutingDesired, RoutingObserved, VoiceRouting } from "@/integrations/voice-routing/types";
import { desiredFor, observedMatches } from "./desired";

/**
 * The routing tick (red-team F2, L-019, L-027). For every active business:
 *   1. desired  = what the pause rows say now, from the database (never stored);
 *   2. READ the provider (every tick, whatever we last wrote);
 *   3. only when what was read differs from desired: APPLY, then READ again;
 *   4. record what the LAST read saw (not what we sent), through the service-only function.
 * A provider reset, an agent publish or a changed voicemail number is therefore corrected on the next tick, and a
 * write whose answer was lost is judged by the read that follows it, never assumed.
 *
 * Each business takes its turn (routing_claim_service, a short lease): a tick that finds another tick on a business
 * leaves it alone, and the desired state is read again, for that business alone, after the claim and again just
 * before any apply, so a slow tick never applies a state that has since changed. A suspended business is only read
 * and recorded: the job never changes the provider for it.
 */

const DesiredRow = z.object({
  tenant_id: z.string(),
  status: z.string(),
  paused: z.boolean(),
  voicemail_number: z.string().nullable(),
});
type DesiredRowT = z.infer<typeof DesiredRow>;
/** How long one business stays claimed by a tick (seconds); a record releases it earlier. */
const LEASE_SECONDS = 30;
const PriorRow = z.object({
  tenant_id: z.string(),
  adapter_status: z.enum(["not_connected", "observed", "unknown"]),
  observed_paused: z.boolean().nullable(),
  observed_forward_to: z.string().nullable(),
});

export interface RoutingTickResult {
  checked: number;
  /** The provider was changed and the read-back matched, first time for this state. */
  applied: number;
  /** The provider was changed back to a state it had already been in (something else moved it). */
  reapplied: number;
  /** Nothing to do: the provider already matched. */
  unchanged: number;
  notConnected: number;
  /** Suspended businesses: read and recorded, never changed. */
  suspended: number;
  /** Another tick had this business's turn. */
  busy: number;
  /** The provider could not be read, or still differs after an apply. */
  failed: number;
  stoppedEarly: boolean;
}

export interface RoutingTickOptions {
  /** Only this business (the "Try again" button). */
  tenantId?: string;
  /** Stop starting new businesses after this long. */
  budgetMs?: number;
}

/** The desired state of one business, read fresh; null when it is not listed (or cannot be read). */
async function loadDesired(db: SupabaseClient, tenantId: string): Promise<DesiredRowT | null> {
  const res = await db.rpc("routing_desired_service", { p_tenant_id: tenantId });
  if (res.error) return null;
  return z.array(DesiredRow).parse(res.data)[0] ?? null;
}

async function claim(db: SupabaseClient, tenantId: string): Promise<boolean> {
  const res = await db.rpc("routing_claim_service", { p_tenant_id: tenantId, p_lease_seconds: LEASE_SECONDS });
  return !res.error && res.data === true;
}

async function safeRead(routing: VoiceRouting, tenantId: string): Promise<RoutingObserved> {
  try {
    return await routing.read(tenantId);
  } catch {
    return { status: "unknown", errorCode: "read_failed" };
  }
}

async function safeApply(routing: VoiceRouting, tenantId: string, desired: RoutingDesired): Promise<RoutingApplyResult> {
  try {
    return await routing.apply(tenantId, desired);
  } catch {
    // The write may or may not have landed (L-027): the read that follows decides.
    return { status: "unknown", errorCode: "apply_failed" };
  }
}

interface Recorded {
  status: "not_connected" | "observed" | "unknown";
  paused: boolean | null;
  forwardTo: string | null;
  inSync: boolean | null;
  applied: boolean;
  errorCode: string | null;
  audit: "routing.applied" | "routing.reapplied" | null;
  desiredPaused: boolean;
}

async function record(db: SupabaseClient, tenantId: string, r: Recorded): Promise<boolean> {
  const { data, error } = await db.rpc("routing_observed_record_service", {
    p_tenant_id: tenantId,
    p_adapter_status: r.status,
    p_observed_paused: r.paused,
    p_observed_forward_to: r.forwardTo,
    p_in_sync: r.inSync,
    p_applied: r.applied,
    p_error_code: r.errorCode,
    p_audit_action: r.audit,
    p_desired_paused: r.desiredPaused,
  });
  return !error && (data as { ok?: boolean } | null)?.ok === true;
}

function fromObserved(o: RoutingObserved): Pick<Recorded, "status" | "paused" | "forwardTo"> {
  if (o.status === "observed") return { status: "observed", paused: o.paused, forwardTo: o.forwardTo };
  return { status: o.status, paused: null, forwardTo: null };
}

export async function runRoutingTick(
  db: SupabaseClient,
  routing: VoiceRouting,
  options: RoutingTickOptions = {},
): Promise<RoutingTickResult> {
  const result: RoutingTickResult = {
    checked: 0, applied: 0, reapplied: 0, unchanged: 0, notConnected: 0, suspended: 0, busy: 0, failed: 0, stoppedEarly: false,
  };
  const started = Date.now();
  const budget = options.budgetMs ?? 45_000;

  // Which businesses to visit. Each one is claimed and read again below, so this list is only a list of ids.
  const listRes = await db.rpc("routing_desired_service", options.tenantId ? { p_tenant_id: options.tenantId } : {});
  if (listRes.error) throw new Error("routing desired state could not be read");
  const rows = z.array(DesiredRow).parse(listRes.data).filter((r) => !options.tenantId || r.tenant_id === options.tenantId);

  for (const listed of rows) {
    if (Date.now() - started > budget) {
      result.stoppedEarly = true;
      break;
    }
    const tenantId = listed.tenant_id;
    try {
      if (!(await claim(db, tenantId))) {
        result.busy += 1;
        continue;
      }
      result.checked += 1;
      const row = (await loadDesired(db, tenantId)) ?? listed;
      const priorRes = await db
        .from("receptionist_routing")
        .select("tenant_id, adapter_status, observed_paused, observed_forward_to")
        .eq("tenant_id", tenantId)
        .maybeSingle();
      const before = priorRes.error || !priorRes.data ? undefined : PriorRow.parse(priorRes.data);

      let { desired, blocked } = desiredFor({ paused: row.paused, voicemailNumber: row.voicemail_number });
      const blockedCode = blocked;
      const first = await safeRead(routing, tenantId);

      // A suspended business: say what the provider holds, change nothing.
      if (row.status !== "active") {
        await record(db, tenantId, {
          ...fromObserved(first), inSync: null, applied: false, errorCode: "suspended", audit: null, desiredPaused: desired.paused,
        });
        result.suspended += 1;
        continue;
      }

      if (first.status === "not_connected") {
        const ok = await record(db, tenantId, {
          ...fromObserved(first), inSync: null, applied: false, errorCode: blockedCode, audit: null, desiredPaused: desired.paused,
        });
        result.notConnected += 1;
        if (!ok) result.failed += 1;
        continue;
      }
      if (first.status === "unknown") {
        await record(db, tenantId, {
          ...fromObserved(first), inSync: false, applied: false, errorCode: first.errorCode, audit: null, desiredPaused: desired.paused,
        });
        result.failed += 1;
        continue;
      }

      if (observedMatches({ paused: first.paused, forwardTo: first.forwardTo }, desired)) {
        const ok = await record(db, tenantId, {
          ...fromObserved(first), inSync: true, applied: false, errorCode: blockedCode, audit: null, desiredPaused: desired.paused,
        });
        result.unchanged += 1;
        if (!ok) result.failed += 1;
        continue;
      }

      // It differs. The business's state may have changed while the provider was being read: read it again before
      // changing anything, and act on that.
      const again = await loadDesired(db, tenantId);
      if (!again || again.status !== "active") {
        result.failed += 1;
        continue;
      }
      if (again.paused !== row.paused || again.voicemail_number !== row.voicemail_number) {
        ({ desired, blocked } = desiredFor({ paused: again.paused, voicemailNumber: again.voicemail_number }));
        if (observedMatches({ paused: first.paused, forwardTo: first.forwardTo }, desired)) {
          const ok = await record(db, tenantId, {
            ...fromObserved(first), inSync: true, applied: false, errorCode: blocked, audit: null, desiredPaused: desired.paused,
          });
          result.unchanged += 1;
          if (!ok) result.failed += 1;
          continue;
        }
      }

      // Did the last recorded read already match this very state (so something else moved it)?
      const movedBack =
        before?.adapter_status === "observed" &&
        observedMatches({ paused: before.observed_paused, forwardTo: before.observed_forward_to }, desired);

      const applyRes = await safeApply(routing, tenantId, desired);
      const second = await safeRead(routing, tenantId);

      if (second.status === "observed") {
        const inSync = observedMatches({ paused: second.paused, forwardTo: second.forwardTo }, desired);
        const errorCode =
          inSync ? blocked : applyRes.status === "rejected" || applyRes.status === "unknown" ? applyRes.errorCode : "still_differs";
        const ok = await record(db, tenantId, {
          ...fromObserved(second),
          inSync,
          applied: true,
          errorCode,
          audit: inSync ? (movedBack ? "routing.reapplied" : "routing.applied") : null,
          desiredPaused: desired.paused,
        });
        if (inSync && ok) {
          if (movedBack) result.reapplied += 1;
          else result.applied += 1;
        } else {
          result.failed += 1;
        }
        continue;
      }

      // The second read did not show a state: say so, never guess.
      await record(db, tenantId, {
        ...fromObserved(second),
        inSync: second.status === "not_connected" ? null : false,
        applied: applyRes.status !== "not_connected",
        errorCode: second.status === "unknown" ? second.errorCode : blocked,
        audit: null,
        desiredPaused: desired.paused,
      });
      if (second.status === "not_connected") result.notConnected += 1;
      else result.failed += 1;
    } catch {
      // One business failing never stops the others; the next tick tries again.
      result.failed += 1;
    }
  }
  return result;
}
