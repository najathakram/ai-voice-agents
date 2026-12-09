import { type Deps, eventIdFor, settleChange, settleNew } from "./book";
import { sameInstant } from "./provider";

/**
 * Background clean-up for the things a request could not finish (a crash, a timeout, a slow provider).
 * One bounded pass; run it every minute or so from the job route. Every step is idempotent and re-reads the
 * visit, so overlapping with a live request is safe.
 */

export interface SchedulingJobResult {
  expiredHolds: number;
  resumedBookings: number;
  resumedMoves: number;
  healed: number;
  errors: number;
}

const BATCH = 25;
/** A request normally finishes in seconds; anything older than this is stuck and the job takes over. */
const STALE_AFTER_MS = 2 * 60_000;

interface Row {
  id: string;
  tenant_id: string;
  staff_id: string;
  starts_at: string;
  ends_at: string;
  external_calendar_id: string | null;
  external_event_id: string | null;
  pending_change: { staff_id?: string } | null;
}

export async function runSchedulingJobs(deps: Pick<Deps, "service" | "resolve"> & { user?: Deps["user"] }, now: Date = new Date()): Promise<SchedulingJobResult> {
  const full = { ...deps, user: deps.user ?? deps.service } as Deps;
  const result: SchedulingJobResult = { expiredHolds: 0, resumedBookings: 0, resumedMoves: 0, healed: 0, errors: 0 };
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS).toISOString();

  const expired = await deps.service.rpc("appointments_expire_holds_service");
  if (expired.error) result.errors += 1;
  else result.expiredHolds = typeof expired.data === "number" ? expired.data : 0;

  // 1. Bookings that began writing to the outside calendar and never finished.
  const pending = await deps.service
    .from("appointments")
    .select("id, tenant_id")
    .eq("status", "pending_external")
    .lt("updated_at", cutoff)
    .order("updated_at", { ascending: true })
    .limit(BATCH);
  if (pending.error) result.errors += 1;
  for (const r of pending.data ?? []) {
    const out = await settleNew(full, String(r.tenant_id), String(r.id)).catch(() => null);
    if (out === null) result.errors += 1;
    else result.resumedBookings += 1;
  }

  // 2. Moves still waiting for the outside calendar.
  const moves = await deps.service
    .from("appointments")
    .select("id, tenant_id")
    .eq("status", "confirmed")
    .not("pending_change", "is", null)
    .lt("updated_at", cutoff)
    .order("updated_at", { ascending: true })
    .limit(BATCH);
  if (moves.error) result.errors += 1;
  for (const r of moves.data ?? []) {
    const out = await settleChange(full, String(r.tenant_id), String(r.id)).catch(() => null);
    if (out === null) result.errors += 1;
    else result.resumedMoves += 1;
  }

  // 3. Visits marked reconciliation_required whose event can now be found at the right time: settle them.
  //    Anything still unclear stays for a person (it keeps blocking its slot).
  const unclear = await deps.service
    .from("appointments")
    .select("id, tenant_id, staff_id, starts_at, ends_at, external_calendar_id, external_event_id, pending_change")
    .eq("status", "reconciliation_required")
    .not("external_event_id", "is", null)
    .lt("updated_at", cutoff)
    .order("updated_at", { ascending: true })
    .limit(BATCH);
  if (unclear.error) result.errors += 1;
  for (const raw of (unclear.data ?? []) as Row[]) {
    try {
      // A move to another person may have left an event on the old calendar: that needs a human.
      if (raw.pending_change?.staff_id && raw.pending_change.staff_id !== raw.staff_id) continue;
      const handle = await deps.resolve(raw.tenant_id, raw.staff_id);
      if (!handle || handle.calendarId !== raw.external_calendar_id) continue;
      const found = await handle.provider.getEvent(handle.calendarId, raw.external_event_id ?? eventIdFor(raw.id));
      if (found.kind !== "ok") continue;
      if (!sameInstant(found.value.startsAt, new Date(raw.starts_at).toISOString())) continue;
      if (!sameInstant(found.value.endsAt, new Date(raw.ends_at).toISOString())) continue;
      const done = await deps.service.rpc("appointment_confirm_service", {
        p_tenant_id: raw.tenant_id,
        p_id: raw.id,
        p_calendar_id: handle.calendarId,
        p_event_id: found.value.eventId || eventIdFor(raw.id),
      });
      if (done.error) result.errors += 1;
      else result.healed += 1;
    } catch {
      result.errors += 1;
    }
  }
  return result;
}
