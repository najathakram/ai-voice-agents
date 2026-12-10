import { type Deps, reattachVisit, resumeChange, settleNew, settleUnclear, withClaim } from "./book";
import type { VisitResult } from "./book";

/**
 * Background clean-up for the things a request could not finish (a crash, a timeout, a slow provider).
 * One bounded pass; run it every minute or so from the job route.
 *
 * One copy at a time: the run takes a lease (90 s) and exits quietly when another run holds it. Every visit it
 * touches is claimed first (see book.ts), so even a run that overlaps a live request cannot write twice.
 * Bounded per run: at most MAX_VISITS visits, OVERALL_MS in all (a provider call is limited to 8 s by the
 * resolver); what is left waits for the next run. The hold sweep works in batches of 500 and reports what remains.
 *
 * Every pass (settle new bookings, finish moves, recheck visits that need checking, recheck cancels, re-attach
 * visits whose calendar connection was replaced by a reconnect) reserves an
 * equal share of the run's visits, oldest first inside the pass, so a pile of stuck bookings cannot starve the
 * others. Whatever a pass does not use goes to the passes that still have work, in the same order (J2).
 */

export interface SchedulingJobResult {
  /** True when another run held the lease and this one did nothing. */
  skipped: boolean;
  expiredHolds: number;
  /** Stale holds still waiting after this run's batch. */
  remainingHolds: number;
  resumedBookings: number;
  resumedMoves: number;
  /** Visits that were waiting for a person and could be settled (confirmed, or failed because the event is not there). */
  healed: number;
  /** Visits flagged stale by a reconnect whose own event was found on the new connection and re-attached to it. */
  reattached: number;
  /** True when the run stopped at its budget with work left. */
  leftOver: boolean;
  errors: number;
}

export interface JobOptions {
  maxVisits?: number;
  overallMs?: number;
  leaseSeconds?: number;
  /** Test seam: milliseconds clock. */
  clock?: () => number;
}

export const JOB_NAME = "scheduling";
const MAX_VISITS = 10;
const OVERALL_MS = 50_000;
const LEASE_SECONDS = 90;
/** A request normally finishes in seconds; anything older than this is stuck and the job takes over. */
const STALE_AFTER_MS = 2 * 60_000;
const FETCH = 25;

interface Candidate {
  id: string;
  tenant_id: string;
}

export async function runSchedulingJobs(
  deps: Pick<Deps, "service" | "resolve"> & { user?: Deps["user"] },
  now: Date = new Date(),
  options: JobOptions = {},
): Promise<SchedulingJobResult> {
  const result: SchedulingJobResult = {
    skipped: false,
    expiredHolds: 0,
    remainingHolds: 0,
    resumedBookings: 0,
    resumedMoves: 0,
    healed: 0,
    reattached: 0,
    leftOver: false,
    errors: 0,
  };
  const clock = options.clock ?? (() => Date.now());
  const startedAt = clock();
  const maxVisits = options.maxVisits ?? MAX_VISITS;
  const overallMs = options.overallMs ?? OVERALL_MS;

  const lease = await deps.service.rpc("job_lease_acquire_service", { p_name: JOB_NAME, p_seconds: options.leaseSeconds ?? LEASE_SECONDS });
  if (lease.error || typeof lease.data !== "string") {
    result.skipped = true;
    return result;
  }
  const leaseToken = lease.data;
  try {
    const full = { ...deps, user: deps.user ?? deps.service, now: () => now } as Deps;
    const cutoff = new Date(now.getTime() - STALE_AFTER_MS).toISOString();
    // A call that ran out of time is not looked at again before its wait is over.
    const due = `recheck_after.is.null,recheck_after.lte.${now.toISOString()}`;

    const expired = await deps.service.rpc("appointments_expire_holds_service");
    const swept = expired.data as { expired?: unknown; remaining?: unknown } | null;
    if (expired.error || !swept) result.errors += 1;
    else {
      result.expiredHolds = typeof swept.expired === "number" ? swept.expired : 0;
      result.remainingHolds = typeof swept.remaining === "number" ? swept.remaining : 0;
    }

    async function candidates(build: () => PromiseLike<{ data: unknown; error: unknown }>): Promise<Candidate[]> {
      const found = await build();
      if (found.error) result.errors += 1;
      return ((found.data ?? []) as Candidate[]).map((r) => ({ id: String(r.id), tenant_id: String(r.tenant_id) }));
    }

    async function reattachCandidates(): Promise<Candidate[]> {
      const found = await deps.service
        .from("appointments")
        .select("id, tenant_id, staff_id, external_calendar_id, external_connection_id")
        .eq("status", "confirmed")
        .eq("external_stale", true)
        .is("pending_change", null)
        .not("external_event_id", "is", null)
        .not("external_connection_id", "is", null)
        .order("updated_at", { ascending: true })
        .limit(FETCH * 4);
      if (found.error) {
        result.errors += 1;
        return [];
      }
      const out: Candidate[] = [];
      for (const r of (found.data ?? []) as Array<{ id: string; tenant_id: string; staff_id: string; external_calendar_id: string | null; external_connection_id: string | null }>) {
        if (out.length >= FETCH) break;
        const live = await deps.resolve.forStaff(r.tenant_id, r.staff_id);
        if (live.kind === "ready" && live.handle.calendarId === r.external_calendar_id && live.handle.connectionId !== r.external_connection_id) {
          out.push({ id: String(r.id), tenant_id: String(r.tenant_id) });
        }
      }
      return out;
    }

    const passes: Pass[] = [
      {
        // 1. Bookings that began writing to the outside calendar and never finished.
        rows: await candidates(() =>
          deps.service.from("appointments").select("id, tenant_id").eq("status", "pending_external").lt("updated_at", cutoff).or(due).order("updated_at", { ascending: true }).limit(FETCH),
        ),
        run: (c) => settleNew(full, c.tenant_id, c.id),
        count: () => void (result.resumedBookings += 1),
      },
      {
        // 2. Moves still waiting for the outside calendar.
        rows: await candidates(() =>
          deps.service.from("appointments").select("id, tenant_id").eq("status", "confirmed").not("pending_change", "is", null).lt("updated_at", cutoff).order("updated_at", { ascending: true }).limit(FETCH),
        ),
        run: (c) => resumeChange(full, c.tenant_id, c.id),
        count: () => void (result.resumedMoves += 1),
      },
      {
        // 3. Visits marked reconciliation_required whose event can now be found: settle them. Anything still unclear
        //    stays for a person (it keeps blocking its slot; the owner decides with Keep or Cancel).
        rows: await candidates(() =>
          deps.service.from("appointments").select("id, tenant_id").eq("status", "reconciliation_required").not("external_event_id", "is", null).or("recheck_op.is.null,recheck_op.neq.delete").lt("updated_at", cutoff).or(due).order("updated_at", { ascending: true }).limit(FETCH),
        ),
        run: (c) => withClaim(full, c.tenant_id, c.id, (token) => settleUnclear(full, c.tenant_id, c.id, token)),
        count: (settled) => void (settled && (result.healed += 1)),
      },
      {
        // 4. Cancels that ran out of time: the same check (the event still there means the delete did not land).
        rows: await candidates(() =>
          deps.service.from("appointments").select("id, tenant_id").eq("status", "reconciliation_required").eq("recheck_op", "delete").lt("updated_at", cutoff).or(due).order("updated_at", { ascending: true }).limit(FETCH),
        ),
        run: (c) => withClaim(full, c.tenant_id, c.id, (token) => settleUnclear(full, c.tenant_id, c.id, token)),
        count: (settled) => void (settled && (result.healed += 1)),
      },
      {
        // 5. Visits flagged stale because their connection was replaced: re-attached only when the visit's own event is
        //    found on the person's new connection (same calendar id, same times). Cheap checks first, no provider call.
        rows: await reattachCandidates(),
        run: (c) => withClaim(full, c.tenant_id, c.id, (token) => reattachVisit(full, c.tenant_id, c.id, token)),
        count: (settled) => void (settled && (result.reattached += 1)),
      },
    ];

    let budget = maxVisits;
    const outOfTime = () => clock() - startedAt >= overallMs;
    const share = Math.max(1, Math.floor(maxVisits / passes.length));
    async function work(pass: Pass, limit: number): Promise<void> {
      let used = 0;
      while (used < limit && pass.rows.length > 0 && budget > 0 && !outOfTime()) {
        const row = pass.rows.shift()!;
        used += 1;
        budget -= 1;
        const out = await pass.run(row).catch(() => null);
        if (out === null) result.errors += 1;
        else pass.count(out.ok || out.status === "failed");
      }
    }
    for (const pass of passes) await work(pass, share); // every pass gets its share first
    for (const pass of passes) await work(pass, budget); // then what is left goes to whoever still has work
    result.leftOver = passes.some((p) => p.rows.length > 0);
  } finally {
    await deps.service.rpc("job_lease_release_service", { p_name: JOB_NAME, p_token: leaseToken }).then(
      () => undefined,
      () => undefined,
    );
  }
  return result;
}

interface Pass {
  rows: Candidate[];
  run: (c: Candidate) => Promise<VisitResult>;
  count: (ok: boolean) => void;
}
