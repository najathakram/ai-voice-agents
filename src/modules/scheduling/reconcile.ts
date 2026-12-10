import { type Deps, stepRow, withClaim } from "./book";

/**
 * Background clean-up for what a request could not finish (a crash, a timeout, a slow provider, a reconnect). One
 * bounded run; call it every minute or so from the job route.
 *
 * One copy at a time: the run takes a lease (90 s) and exits quietly when another run holds it. Every visit it touches
 * is claimed first (see book.ts), so a run that overlaps a live request cannot write twice.
 *
 * Order: the hold sweep, then the database's own flagging (ages and dead connections; no provider call), both
 * unbudgeted. Then three passes over the ledger, oldest activity first, each with a COUNT share and a TIME share
 * measured from the pass's own start, so a pile of stuck bookings cannot starve the rest:
 *   booking: the current row of a visit waiting for its calendar (4 rows, 20 s);
 *   upkeep: every other row that is not converged (6 rows, 20 s);
 *   adopt: rows whose connection was replaced, moved to the person's new connection once the event is found there (2 rows, 10 s).
 * A row starts only while the pass is inside both shares and the run is inside 50 s and 12 rows. What is left then goes
 * to one more round in the same order, limited only by what remains of the run's rows and time.
 */

export interface SchedulingJobResult {
  /** True when another run held the lease and this one did nothing. */
  skipped: boolean;
  expiredHolds: number;
  /** Stale holds still waiting after this run's batch. */
  remainingHolds: number;
  /** Rows the database concluded on its own: booking sent to checking, never-sent rows ended, rows flagged for a person. */
  flagged: number;
  /** Rows flagged for a person because they stayed unsettled for 30 minutes. */
  agedOut: number;
  /** Rows worked on, per pass. */
  steps: { booking: number; upkeep: number; adopt: number };
  /** Rows moved to a person's new connection. */
  adopted: number;
  /** True when the run stopped at its budget with work left. */
  leftOver: boolean;
  errors: number;
}

export interface JobOptions {
  maxRows?: number;
  overallMs?: number;
  leaseSeconds?: number;
  /** Test seam: milliseconds clock. */
  clock?: () => number;
}

export const JOB_NAME = "scheduling";
const MAX_ROWS = 12;
const OVERALL_MS = 50_000;
const LEASE_SECONDS = 90;

type Kind = "booking" | "upkeep" | "adopt";
const PASSES: ReadonlyArray<{ kind: Kind; rows: number; ms: number }> = [
  { kind: "booking", rows: 4, ms: 20_000 },
  { kind: "upkeep", rows: 6, ms: 20_000 },
  { kind: "adopt", rows: 2, ms: 10_000 },
];

interface Due {
  row_id: string;
  tenant_id: string;
  appointment_id: string;
  new_connection_id: string | null;
}

export async function runSchedulingJobs(deps: Pick<Deps, "service" | "resolve">, options: JobOptions = {}): Promise<SchedulingJobResult> {
  const result: SchedulingJobResult = {
    skipped: false,
    expiredHolds: 0,
    remainingHolds: 0,
    flagged: 0,
    agedOut: 0,
    steps: { booking: 0, upkeep: 0, adopt: 0 },
    adopted: 0,
    leftOver: false,
    errors: 0,
  };
  const clock = options.clock ?? (() => Date.now());
  const startedAt = clock();
  const maxRows = options.maxRows ?? MAX_ROWS;
  const overallMs = options.overallMs ?? OVERALL_MS;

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
      result.expiredHolds = typeof holds.expired === "number" ? holds.expired : 0;
      result.remainingHolds = typeof holds.remaining === "number" ? holds.remaining : 0;
    }
    const flagged = await deps.service.rpc("calendar_events_flag_service");
    const f = flagged.data as { reconciled?: unknown; never_sent?: unknown; flagged?: unknown; aged_out?: unknown } | null;
    if (flagged.error || !f) result.errors += 1;
    else {
      const n = (v: unknown) => (typeof v === "number" ? v : 0);
      result.flagged = n(f.reconciled) + n(f.never_sent) + n(f.flagged);
      result.agedOut = n(f.aged_out);
    }

    /** Works one row. Booking and upkeep take the visit's claim and step the row; adopt looks for the event first. */
    async function work(kind: Kind, due: Due): Promise<void> {
      if (kind === "adopt") {
        const moved = await withClaim(deps, due.tenant_id, due.appointment_id, (token) => adopt(deps, due, token));
        if (moved === true) result.adopted += 1;
        return;
      }
      await withClaim(deps, due.tenant_id, due.appointment_id, (token) => stepRow(deps, due.tenant_id, due.row_id, token));
    }

    let used = 0;
    const lists = new Map<Kind, Due[]>();
    const run = async (kind: Kind, share: { rows: number; ms: number } | null): Promise<void> => {
      const passStart = clock();
      if (!lists.has(kind)) {
        const found = await deps.service.rpc("calendar_events_due_service", { p_kind: kind, p_limit: Math.min(200, maxRows + 1) });
        if (found.error) result.errors += 1;
        lists.set(kind, ((found.data ?? []) as Due[]).slice());
      }
      const list = lists.get(kind)!;
      let count = 0;
      while (list.length > 0 && used < maxRows && clock() - startedAt < overallMs && (!share || (count < share.rows && clock() - passStart < share.ms))) {
        const due = list.shift()!;
        count += 1;
        used += 1;
        result.steps[kind] += 1;
        await work(kind, due).catch(() => void (result.errors += 1));
      }
    };
    for (const p of PASSES) await run(p.kind, p);
    for (const p of PASSES) await run(p.kind, null);
    result.leftOver = PASSES.some((p) => (lists.get(p.kind)?.length ?? 0) > 0);
  } finally {
    await deps.service.rpc("job_lease_release_service", { p_name: JOB_NAME, p_token: leaseToken }).then(
      () => undefined,
      () => undefined,
    );
  }
  return result;
}

/**
 * A row whose connection was replaced: only when the event is found on the person's new connection (its own calendar id
 * and event id from the ledger) is the row moved there. Everything else is left to the ordinary steps. Claim held.
 */
async function adopt(deps: Pick<Deps, "service" | "resolve">, due: Due, token: string): Promise<boolean> {
  if (!due.new_connection_id) return false;
  const row = await deps.service.from("calendar_events").select("calendar_id, event_id").eq("tenant_id", due.tenant_id).eq("id", due.row_id).maybeSingle();
  const r = row.data as { calendar_id?: string; event_id?: string } | null;
  if (!r?.calendar_id || !r.event_id) return false;
  const lookup = await deps.resolve.forConnection(due.tenant_id, due.new_connection_id);
  if (lookup.kind !== "ready") return false;
  const found = await lookup.handle.provider.getEvent(r.calendar_id, r.event_id);
  if (found.kind !== "ok") return false;
  const adopted = await deps.service.rpc("calendar_event_adopt_service", {
    p_tenant_id: due.tenant_id,
    p_row_id: due.row_id,
    p_token: token,
    p_connection_id: due.new_connection_id,
  });
  return !adopted.error && typeof (adopted.data as { error?: unknown } | null)?.error !== "string";
}
