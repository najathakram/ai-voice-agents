import type { SupabaseClient } from "@supabase/supabase-js";
import { readPagesById } from "@/lib/read-pages";
import type { CalendarResolver } from "./provider";
import { type BusyBlock, computeSlotsReport, explainConflict, type SlotInput, type SlotsReport } from "./slots";
import { isOpenItem, OPEN_ITEM_STATUSES } from "./status";
import type {
  AppointmentRow,
  AppointmentStatus,
  AppointmentTypeRow,
  BusinessHoursRow,
  CalendarLeftover,
  CalendarState,
  ClosedDateRow,
  ConnectionRow,
  SchedulingSetup,
  StaffColor,
  StaffRow,
} from "./types";

/**
 * Reads for the calendar and settings screens. Every read goes through the SIGNED-IN member's client, so row-level
 * security (not this code) decides what is visible; the tenant id is still always in the filter. Provider free/busy
 * is the one thing that needs the service side, and it comes in through the injected resolver.
 */

type Json = Record<string, unknown>;
const s = (v: unknown): string => String(v);
const sn = (v: unknown): string | null => (typeof v === "string" ? v : null);

export const VISIT_LIMIT = 500;
const BUSY_CAP = 2000;

export async function loadSetup(db: SupabaseClient, tenantId: string): Promise<SchedulingSetup> {
  const [staff, types, links, hours, closed, conns] = await Promise.all([
    db.from("staff").select("id, user_id, name, role_label, color, active").eq("tenant_id", tenantId).order("name"),
    db
      .from("appointment_types")
      .select("id, name, duration_minutes, buffer_before_minutes, buffer_after_minutes, min_lead_minutes, horizon_days, active")
      .eq("tenant_id", tenantId)
      .order("name"),
    db.from("staff_appointment_types").select("staff_id, appointment_type_id").eq("tenant_id", tenantId),
    db.from("business_hours").select("weekday, opens, closes").eq("tenant_id", tenantId).order("weekday").order("opens"),
    db.from("closed_dates").select("id, day, reason").eq("tenant_id", tenantId).order("day"),
    db
      .from("calendar_connections")
      .select("id, staff_id, provider, provider_calendar_id, account_email, status, last_checked_at, last_error_code")
      .eq("tenant_id", tenantId)
      // The live connection of each person only (connected, or in error = access withdrawn): a revoked or replaced one is history.
      .in("status", ["connected", "error"]),
  ]);
  for (const r of [staff, types, links, hours, closed, conns]) if (r.error) throw new Error("scheduling setup read failed");

  const staffTypes: Record<string, string[]> = {};
  for (const l of (links.data ?? []) as Json[]) (staffTypes[s(l.staff_id)] ??= []).push(s(l.appointment_type_id));

  return {
    staff: ((staff.data ?? []) as Json[]).map(
      (r): StaffRow => ({ id: s(r.id), userId: sn(r.user_id), name: s(r.name), roleLabel: sn(r.role_label), color: r.color as StaffColor, active: r.active === true }),
    ),
    types: ((types.data ?? []) as Json[]).map(
      (r): AppointmentTypeRow => ({
        id: s(r.id),
        name: s(r.name),
        durationMinutes: Number(r.duration_minutes),
        bufferBeforeMinutes: Number(r.buffer_before_minutes),
        bufferAfterMinutes: Number(r.buffer_after_minutes),
        minLeadMinutes: Number(r.min_lead_minutes),
        horizonDays: Number(r.horizon_days),
        active: r.active === true,
      }),
    ),
    staffTypes,
    hours: ((hours.data ?? []) as Json[]).map((r): BusinessHoursRow => ({ weekday: Number(r.weekday), opens: s(r.opens), closes: s(r.closes) })),
    closedDates: ((closed.data ?? []) as Json[]).map((r): ClosedDateRow => ({ id: s(r.id), day: s(r.day), reason: sn(r.reason) })),
    connections: ((conns.data ?? []) as Json[]).map(
      (r): ConnectionRow => ({
        id: s(r.id),
        staffId: s(r.staff_id),
        provider: "google",
        providerCalendarId: s(r.provider_calendar_id),
        accountEmail: sn(r.account_email),
        status: r.status as ConnectionRow["status"],
        lastCheckedAt: sn(r.last_checked_at),
        lastErrorCode: sn(r.last_error_code),
      }),
    ),
  };
}

const APPOINTMENT_COLUMNS =
  "id, staff_id, appointment_type_id, contact_id, lead_id, source_call_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, finished_at, calendar:appointment_calendar_state, site_address, notes, created_by_kind, cancel_reason, external_conflict, created_at";

function toAppointment(r: Json): AppointmentRow {
  const calendar: CalendarState = r.calendar === "syncing" || r.calendar === "synced" || r.calendar === "needs_person" ? r.calendar : "none";
  return {
    id: s(r.id),
    staffId: s(r.staff_id),
    appointmentTypeId: s(r.appointment_type_id),
    contactId: sn(r.contact_id),
    leadId: sn(r.lead_id),
    sourceCallId: sn(r.source_call_id),
    startsAt: s(r.starts_at),
    endsAt: s(r.ends_at),
    blockStart: s(r.block_start),
    blockEnd: s(r.block_end),
    status: r.status as AppointmentStatus,
    holdExpiresAt: sn(r.hold_expires_at),
    finishedAt: sn(r.finished_at),
    calendar,
    externalStale: calendar === "needs_person",
    siteAddress: sn(r.site_address),
    notes: sn(r.notes),
    createdByKind: r.created_by_kind === "receptionist" ? "receptionist" : "user",
    cancelReason: sn(r.cancel_reason),
    externalConflict: r.external_conflict === true,
    createdAt: s(r.created_at),
  };
}

/** Visits that overlap [from, to), soonest first. Cancelled, failed and expired ones are left out unless asked for. */
export async function listAppointments(
  db: SupabaseClient,
  tenantId: string,
  range: { from: string; to: string },
  opts: { staffId?: string; includeInactive?: boolean } = {},
): Promise<{ items: AppointmentRow[]; truncated: boolean }> {
  let q = db
    .from("appointments")
    .select(APPOINTMENT_COLUMNS)
    .eq("tenant_id", tenantId)
    .lt("starts_at", range.to)
    .gt("ends_at", range.from)
    .order("starts_at")
    .limit(VISIT_LIMIT + 1);
  if (opts.staffId) q = q.eq("staff_id", opts.staffId);
  if (!opts.includeInactive) q = q.in("status", ["held", "pending_external", "confirmed", "reconciliation_required", "completed", "no_show"]);
  const { data, error } = await q;
  if (error) throw new Error("appointments read failed");
  const rows = ((data ?? []) as Json[]).map(toAppointment);
  return { items: rows.slice(0, VISIT_LIMIT), truncated: rows.length > VISIT_LIMIT };
}

/** Open items: visits somebody has to look at (tentative, waiting for the calendar, needs checking, could not book, hold ran out). */
export async function listOpenItems(db: SupabaseClient, tenantId: string, limit = 100): Promise<AppointmentRow[]> {
  const [byStatus, waiting] = await Promise.all([
    db.from("appointments").select(APPOINTMENT_COLUMNS).eq("tenant_id", tenantId).in("status", [...OPEN_ITEM_STATUSES]).order("starts_at").limit(limit),
    // A booked visit whose calendar has not caught up, or needs a person. (The computed field is filtered by the database.)
    db.from("appointments").select(APPOINTMENT_COLUMNS).eq("tenant_id", tenantId).eq("status", "confirmed").in("appointment_calendar_state", ["syncing", "needs_person"]).order("starts_at").limit(limit),
  ]);
  if (byStatus.error || waiting.error) throw new Error("open items read failed");
  const all = [...((byStatus.data ?? []) as Json[]), ...((waiting.data ?? []) as Json[])].map(toAppointment);
  return all.filter((a) => isOpenItem(a.status, a.calendar === "syncing" || a.externalStale)).sort((a, b) => a.startsAt.localeCompare(b.startsAt)).slice(0, limit);
}

/**
 * Calendar events we may have left on someone's calendar that a person has to deal with (live ledger rows flagged
 * `needs_person`): the visit's time, whose calendar, and the account. Read through the member's own client.
 */
export async function listCalendarLeftovers(db: SupabaseClient, tenantId: string): Promise<CalendarLeftover[]> {
  const visits = await db
    .from("appointments")
    .select("id, starts_at, calendar_connection_id, sync_problem, sync_seen_starts_at, sync_seen_ends_at, staff_id")
    .eq("tenant_id", tenantId)
    // A past no_calendar row is shown nowhere (every consumer counts only upcoming ones) and would pile up behind the limit.
    .or(`sync_problem.in.(edited_in_google,removed_in_google,duplicate,refused,stale),and(sync_problem.eq.no_calendar,starts_at.gt.${new Date().toISOString()})`)
    .in("status", ["pending_external", "confirmed", "reconciliation_required", "completed", "no_show"])
    .order("starts_at")
    .limit(VISIT_LIMIT);
  if (visits.error) throw new Error("calendar leftovers read failed");
  const rows = (visits.data ?? []) as Json[];
  if (rows.length === 0) return [];
  const [conns, people] = await Promise.all([
    db.from("calendar_connections").select("id, account_email").eq("tenant_id", tenantId).in("id", rows.map((r) => s(r.calendar_connection_id)).filter((x) => x !== "null")),
    db.from("staff").select("id, name").eq("tenant_id", tenantId).in("id", rows.map((r) => s(r.staff_id))),
  ]);
  if (conns.error || people.error) throw new Error("calendar leftovers read failed");
  const emailOf = new Map(((conns.data ?? []) as Json[]).map((c) => [s(c.id), sn(c.account_email)]));
  const nameOf = new Map(((people.data ?? []) as Json[]).map((p) => [s(p.id), s(p.name)]));
  return rows.map(
    (r): CalendarLeftover => ({
      appointmentId: s(r.id),
      startsAt: new Date(s(r.starts_at)).toISOString(),
      staffId: s(r.staff_id),
      staffName: nameOf.get(s(r.staff_id)) ?? "",
      accountEmail: emailOf.get(s(r.calendar_connection_id)) ?? null,
      problem: s(r.sync_problem) as CalendarLeftover["problem"],
      seenStartsAt: sn(r.sync_seen_starts_at) ? new Date(s(r.sync_seen_starts_at)).toISOString() : null,
      seenEndsAt: sn(r.sync_seen_ends_at) ? new Date(s(r.sync_seen_ends_at)).toISOString() : null,
    }),
  );
}

// ---------------------------------------------------------------- free times

export interface SlotQuery {
  appointmentTypeId: string;
  from: string;
  to: string;
  /** One person; omit for everyone who does this kind of visit. */
  staffId?: string;
  applyLeadTime: boolean;
  stepMinutes?: number;
  now?: Date;
  /** Skip this visit's own block (moving it onto an overlapping time). */
  ignoreAppointmentId?: string;
}

export async function tenantZone(db: SupabaseClient, tenantId: string): Promise<string> {
  const { data, error } = await db.from("tenants").select("timezone").eq("id", tenantId).maybeSingle();
  if (error || !data) throw new Error("tenant read failed");
  return String((data as Json).timezone);
}

/** Everything the slot rules need, from one consistent read, plus the outside calendars' busy times. */
export async function slotInputFor(
  db: SupabaseClient,
  resolve: CalendarResolver,
  tenantId: string,
  q: SlotQuery,
  setup?: SchedulingSetup,
): Promise<SlotInput> {
  const [zone, loaded] = await Promise.all([tenantZone(db, tenantId), setup ? Promise.resolve(setup) : loadSetup(db, tenantId)]);
  const type = loaded.types.find((t) => t.id === q.appointmentTypeId && t.active);
  if (!type) throw new Error("unknown visit type");
  const people = loaded.staff.filter((p) => {
    if (!p.active) return false;
    if (q.staffId && p.id !== q.staffId) return false;
    const list = loaded.staffTypes[p.id];
    return !list || list.includes(type.id);
  });

  const margin = 24 * 60 * 60_000;
  const lo = new Date(Date.parse(q.from) - margin).toISOString();
  const hi = new Date(Date.parse(q.to) + margin).toISOString();
  // Every visit in the window, page after page (the API answers at most 1,000 rows a request). Offering a time against a
  // partial list could double-book, so a window with more than the cap fails the read like any other error.
  const read = await readPagesById<Json & { id: string }>(
    (after, size) => {
      const query = db
        .from("appointments")
        .select("id, staff_id, block_start, block_end, starts_at, ends_at, calendar_connection_id")
        .eq("tenant_id", tenantId)
        .in("status", ["held", "pending_external", "confirmed", "reconciliation_required"])
        .lt("block_start", hi)
        .gt("block_end", lo)
        .order("id")
        .limit(size);
      return after ? query.gt("id", after) : query;
    },
    BUSY_CAP,
  );
  if (!read || read.capped) throw new Error("busy read failed");
  const rows = read.rows;
  const visits = rows.filter((v) => v.id !== q.ignoreAppointmentId);
  const busy: BusyBlock[] = visits.map((v) => ({
    staffId: s(v.staff_id),
    start: new Date(s(v.block_start)).toISOString(),
    end: new Date(s(v.block_end)).toISOString(),
    source: "visit",
    appointmentId: s(v.id),
  }));

  // Outside busy times, per person with a connection. A person whose calendar cannot be read is offered only what
  // our own records allow (the outside check then happens when the visit is written), and the answer SAYS so
  // (`externalUnavailable`): not being able to look is not the same as nothing being there.
  // All people at once (each has their own connection, so no shared token refresh): the wait is the slowest calendar,
  // not the sum, which keeps a voice request inside its tool cut (Q45-F1). null = could not look.
  const outside = await Promise.all(
    people.map(async (p): Promise<BusyBlock[] | null> => {
      const lookup = await resolve.forStaff(tenantId, p.id).catch(() => null);
      if (!lookup || lookup.kind === "unavailable") return null;
      if (lookup.kind === "none") return [];
      const handle = lookup.handle;
      const out = await handle.provider.freeBusy(handle.calendarId, { from: lo, to: hi }, zone).catch(() => null);
      if (!out || out.kind !== "ok") return null;
      // From all rows: the visit being moved still has its event on the calendar, and that event is not outside busy time.
      const own = rows.filter((v) => v.staff_id === p.id && typeof v.calendar_connection_id === "string");
      const found: BusyBlock[] = [];
      for (const b of out.value.busy) {
        const bs = Date.parse(b.start);
        const be = Date.parse(b.end);
        // Our own events show up as busy on that calendar: do not count a visit against itself.
        const isOwnEvent = own.some((v) => Date.parse(s(v.starts_at)) === bs && Date.parse(s(v.ends_at)) === be);
        if (isOwnEvent) continue;
        found.push({ staffId: p.id, start: new Date(bs).toISOString(), end: new Date(be).toISOString(), source: "external" });
      }
      return found;
    }),
  );
  const externalUnavailable = outside.some((o) => o === null);
  for (const o of outside) if (o) busy.push(...o);

  return {
    timeZone: zone,
    hours: loaded.hours,
    closedDates: loaded.closedDates.map((c) => c.day),
    type,
    staff: people.map((p) => p.id),
    busy,
    now: q.now ?? new Date(),
    from: q.from,
    to: q.to,
    stepMinutes: q.stepMinutes,
    applyLeadTime: q.applyLeadTime,
    externalUnavailable,
  };
}

/** Free times per person, plus `externalUnavailable` (an outside calendar could not be read) and any unusable hours rows. */
export async function freeSlots(db: SupabaseClient, resolve: CalendarResolver, tenantId: string, q: SlotQuery): Promise<SlotsReport> {
  return computeSlotsReport(await slotInputFor(db, resolve, tenantId, q));
}

/** Why a requested time is taken and what to offer instead (for the "that time is taken" message). */
export async function whyTaken(
  db: SupabaseClient,
  resolve: CalendarResolver,
  tenantId: string,
  q: Omit<SlotQuery, "from" | "to"> & { staffId: string; start: string },
) {
  // Everyone who does this visit, so other people count as alternatives too.
  const everyone = await slotInputFor(db, resolve, tenantId, { ...q, staffId: undefined, from: q.start, to: q.start });
  const { from: _from, to: _to, ...rest } = everyone;
  void _from;
  void _to;
  return explainConflict(rest, { staffId: q.staffId, start: q.start });
}
