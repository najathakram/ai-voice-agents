import type { Deps } from "./book";
import { inBackoff, reconcileCalendar, syncVisit } from "./sync";

/**
 * The scheduling job (P26): one bounded run, called every minute by the database's scheduler through the job route.
 * Every difference between a visit's row and its event on a usable connection is repaired within N = 10 minutes:
 * dirty visits are retried every run (with the connection's backoff of 1, 2, 4, 8 and 10 minutes), and each calendar is
 * listed every 5 minutes (one fifth of the calendars per run). All timers use the database clock.
 *
 * One copy at a time: the run takes a lease (90 s) and exits quietly when another run holds it. There is no per-visit
 * claim any more: every write to a visit's row goes through `calendar_sync_record_service` under the database's locks,
 * which refuses a stale answer, so two overlapping runs cannot write a wrong state (they can at worst repeat a call).
 *
 * Order: the hold sweep, then the database's own flagging (dead connections, 30 minutes of waiting, the 60 minute
 * put-back; no provider call), both unbudgeted. Then the dirty visits (up to `maxRows`, concurrency 8), then the due
 * calendars (up to 200, concurrency 8). A run is cut at 50 s.
 */

export interface SchedulingJobResult {
  /** True when another run held the lease and this one did nothing. */
  skipped: boolean;
  expiredHolds: number;
  /** Stale holds still waiting after this run's batch. */
  remainingHolds: number;
  /** Visits the database moved on its own this run: dead connection, waiting 30 minutes, put back. */
  flagged: number;
  /** Waiting bookings sent to a person because they stayed unsynced for 30 minutes. */
  agedOut: number;
  /** Visits synced and calendars listed this run. */
  steps: { visits: number; calendars: number };
  /** True when the run stopped at its budget with work left. */
  leftOver: boolean;
  errors: number;
}

export interface JobOptions {
  /** Most dirty visits a run works on. */
  maxRows?: number;
  overallMs?: number;
  leaseSeconds?: number;
  /** Most calendars a run lists. */
  maxCalendars?: number;
  concurrency?: number;
  /** Test seam: milliseconds clock. */
  clock?: () => number;
}

export const JOB_NAME = "scheduling";
const MAX_ROWS = 100;
const MAX_CALENDARS = 200;
const OVERALL_MS = 50_000;
const LEASE_SECONDS = 90;
const CONCURRENCY = 8;

interface DueVisit {
  tenant_id: string;
  appointment_id: string;
  connection_id: string;
}
interface DueCalendar {
  tenant_id: string;
  calendar_id: string;
  connection_id: string;
}

const n = (v: unknown): number => (typeof v === "number" ? v : 0);

/** Runs `work` over `list` with at most `limit` at once, starting nothing new after `stop()` is true. */
async function pool<T>(list: T[], limit: number, stop: () => boolean, work: (item: T) => Promise<void>): Promise<number> {
  let next = 0;
  let started = 0;
  const lane = async () => {
    while (next < list.length && !stop()) {
      const item = list[next++]!;
      started += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, lane));
  return started;
}

export async function runSchedulingJobs(deps: Pick<Deps, "service" | "resolve">, options: JobOptions = {}): Promise<SchedulingJobResult> {
  const result: SchedulingJobResult = { skipped: false, expiredHolds: 0, remainingHolds: 0, flagged: 0, agedOut: 0, steps: { visits: 0, calendars: 0 }, leftOver: false, errors: 0 };
  const clock = options.clock ?? (() => Date.now());
  const startedAt = clock();
  const overallMs = options.overallMs ?? OVERALL_MS;
  const outOfTime = () => clock() - startedAt >= overallMs;
  const concurrency = options.concurrency ?? CONCURRENCY;

  const lease = await deps.service.rpc("job_lease_acquire_service", { p_name: JOB_NAME, p_seconds: options.leaseSeconds ?? LEASE_SECONDS });
  if (lease.error || typeof lease.data !== "string") {
    result.skipped = true;
    return result;
  }
  const leaseToken = lease.data;
  try {
    const swept = await deps.service.rpc("appointments_expire_holds_service");
    const holds = swept.data as { expired?: unknown; remaining?: unknown } | null;
    if (swept.error || !holds) result.errors += 1;
    else {
      result.expiredHolds = n(holds.expired);
      result.remainingHolds = n(holds.remaining);
    }
    const flagged = await deps.service.rpc("appointments_flag_stale_service");
    const f = flagged.data as { dead?: unknown; pending_stale?: unknown; confirmed_stale?: unknown; put_back?: unknown } | null;
    if (flagged.error || !f) result.errors += 1;
    else {
      result.agedOut = n(f.pending_stale);
      result.flagged = n(f.dead) + n(f.pending_stale) + n(f.confirmed_stale) + n(f.put_back);
    }

    const maxRows = options.maxRows ?? MAX_ROWS;
    const visits = await deps.service.rpc("calendar_sync_due_service", { p_limit: maxRows + 1 });
    if (visits.error) result.errors += 1;
    const dueVisits = ((visits.data ?? []) as DueVisit[]).slice();
    const workedVisits = await pool(dueVisits.slice(0, maxRows), concurrency, outOfTime, async (d) => {
      // The due list leaves out connections in backoff, but a failure earlier in this very run may have started one.
      if (await inBackoff(deps.service, d.tenant_id, d.connection_id)) return;
      await syncVisit(deps, d.tenant_id, d.appointment_id).catch(() => void (result.errors += 1));
    });
    result.steps.visits = workedVisits;

    const maxCalendars = options.maxCalendars ?? MAX_CALENDARS;
    const cals = await deps.service.rpc("calendar_reconcile_due_service", { p_limit: maxCalendars });
    if (cals.error) result.errors += 1;
    const dueCalendars = ((cals.data ?? []) as DueCalendar[]).slice();
    result.steps.calendars = await pool(dueCalendars, concurrency, outOfTime, async (d) => {
      const r = await reconcileCalendar(deps, d.tenant_id, d.calendar_id, d.connection_id).catch(() => null);
      if (!r) result.errors += 1;
    });
    result.leftOver = dueVisits.length > maxRows || result.steps.visits < Math.min(dueVisits.length, maxRows) || result.steps.calendars < dueCalendars.length;
  } finally {
    await deps.service.rpc("job_lease_release_service", { p_name: JOB_NAME, p_token: leaseToken }).then(
      () => undefined,
      () => undefined,
    );
  }
  return result;
}
