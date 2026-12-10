import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect } from "vitest";
import { confirmVisit, holdVisit, type Deps, type VisitResult } from "@/modules/scheduling/book";
import { type JobOptions, runSchedulingJobs } from "@/modules/scheduling/reconcile";
import { FakeCalendar, fakeResolver, type FakeResolver } from "./fake-calendar";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "./local-db";
import { closeOwnerSql, ownerSql, ownerSqlFast } from "./owner-sql";

/**
 * Shared set-up for the scheduling ledger tests: one synthetic tenant with an owner, an appointment type and open hours,
 * a fake calendar world per test group (`makeEnv`), and the owner-SQL helpers that move time (a wait that is over, a
 * connection that has been unreachable for half an hour). Nothing here leaves the machine.
 */

export const db = serviceClient();
export type Session = Awaited<ReturnType<typeof createMemberSession>>;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const hexOf = (id: string) => id.replaceAll("-", "");
export const iso = (v: unknown) => new Date(String(v)).toISOString();

export function ok(r: VisitResult) {
  if (!r.ok) throw new Error(`expected ok, got ${r.code} ${r.status ?? ""}`);
  return r;
}

export interface LedgerRow {
  id: string;
  appointment_id: string;
  seq: number;
  connection_id: string;
  calendar_id: string;
  event_id: string;
  state: "unknown" | "exists" | "gone" | "released";
  gone_reason: "absent" | "refused" | "never_sent" | null;
  seen_starts_at: string | null;
  seen_ends_at: string | null;
  sent_at: string | null;
  check_after: string | null;
  unsettled_since: string | null;
  needs_person: boolean;
  step_op: string | null;
  created_at: string;
}

export interface World {
  tenantId: string;
  tenant: SyntheticTenant;
  owner: Session;
  staffMember: Session;
  typeId: string;
  /** A fresh day (never reused in this file) at the given UTC hour: inside the 06:00-20:00 local hours in winter. */
  slot: (hourUtc?: number, minute?: number) => string;
  nextDay: () => void;
  makeEnv: (options?: EnvOptions) => Env;
  row: (id: string) => Promise<Record<string, unknown>>;
  ledger: (id: string) => Promise<LedgerRow[]>;
  /** The visit's current ledger row. */
  current: (id: string) => Promise<LedgerRow>;
  /** Shifts every wait, age and unreachable clock of this tenant back by `minutes` (a statement the API roles may not run). */
  age: (minutes: number) => void;
  /** The same, through one open psql session (for tests that age time many times). */
  ageFast: (minutes: number) => Promise<void>;
  /** The wait of timed-out calls is over (`check_after` in the past) for one visit's rows. */
  waitOver: (id: string) => void;
  makeDead: (connectionId: string, attempts?: number) => Promise<void>;
  availability: (connectionId: string) => Promise<{ status: string; unavailable_since: string | null; unavailable_count: number }>;
  /** Lets go of every row and pending visit of every OTHER tenant so a job run is about this tenant only. */
  quiesceOthers: () => void;
}

export interface EnvOptions {
  /** `true`: every person's calendar id is the string "primary" and each connection has its own store (H5). */
  sameId?: boolean;
  /** The real call budget (and its abort signal) in front of the fake calendar. */
  budgetMs?: number;
  /** Record connection health through the database like the real resolver. */
  health?: boolean;
  /** A client to use as the service role (a recording proxy in the property tests). */
  service?: SupabaseClient;
}

export type Env = ReturnType<typeof createEnv>;

function createEnv(w: { tenantId: string; owner: Session }, options: EnvOptions) {
  const sameId = options.sameId ?? false;
  const service = options.service ?? db;
  const fake = new FakeCalendar();
  const fr: FakeResolver = fakeResolver(fake, {
    scoped: sameId,
    budgetMs: options.budgetMs,
    note: options.health
      ? async (connectionId, available) => {
          await db.rpc("calendar_connection_note_available_service", { p_tenant_id: w.tenantId, p_connection_id: connectionId, p_available: available });
        }
      : undefined,
  });
  const connIds = new Map<string, string>();
  const calendarOfStaff = new Map<string, string>();
  const deps = (user: SupabaseClient = w.owner.client): Deps => ({ user, service, resolve: fr.resolver });
  const job = (jobOptions: JobOptions = {}) => runSchedulingJobs({ service, resolve: fr.resolver }, { maxRows: 100, ...jobOptions });
  async function newStaff(withCalendar: boolean): Promise<string> {
    const r = await w.owner.client.rpc("staff_save", {
      p_tenant_id: w.tenantId,
      p_staff_id: null,
      p_name: `Person ${randomUUID().slice(0, 4)}`,
      p_role_label: null,
      p_color: "blue",
      p_user_id: null,
    });
    expect(r.error).toBeNull();
    const id = (r.data as { id: string }).id;
    if (withCalendar) await connect(id);
    return id;
  }
  /** Connects (or reconnects: a NEW connection id every time) and returns the connection id. */
  async function connect(staffId: string, calendar?: string): Promise<string> {
    const connectionId = randomUUID();
    const calendarId = calendar ?? (sameId ? "primary" : `cal-${staffId}`);
    const r = await db.rpc("calendar_connection_save_service", {
      p_tenant_id: w.tenantId,
      p_staff_id: staffId,
      p_connection_id: connectionId,
      p_provider_calendar_id: calendarId,
      p_account_email: `${staffId.slice(0, 6)}@synthetic.test`,
      p_ciphertext: "x",
      p_iv: "x",
      p_auth_tag: "x",
      p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ id: connectionId });
    fr.connect(staffId, connectionId, calendarId);
    connIds.set(staffId, connectionId);
    calendarOfStaff.set(staffId, calendarId);
    return connectionId;
  }
  /** The person withdraws the connection (Disconnect): revoked in the database, nothing can be sent through it. */
  async function disconnect(staffId: string): Promise<void> {
    const conn = connIds.get(staffId)!;
    const r = await db.rpc("calendar_connection_set_status_service", { p_tenant_id: w.tenantId, p_connection_id: conn, p_status: "revoked", p_error_code: null });
    expect(r.error).toBeNull();
    fr.setUnavailable(conn, true);
    fr.forget(staffId);
    connIds.delete(staffId);
  }
  /** Where a person's events live in the fake. */
  const calOf = (staffId: string) => fr.scopedCalendarId(connIds.get(staffId)!, calendarOfStaff.get(staffId)!);
  return { fake, fr, connIds, calendarOfStaff, deps, job, newStaff, connect, disconnect, calOf, service };
}

/** Registers the tenant set-up and tear-down of one test file and returns the helpers. Call at the top level of the file. */
export function defineWorld(label: string, options: { firstDay?: number; horizonDays?: number } = {}): World {
  let dayCounter = options.firstDay ?? 5;
  const userIds: string[] = [];
  const w = {} as World;

  const hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: "06:00", closes: "20:00" }));
  const rows = async (id: string): Promise<LedgerRow[]> => {
    const { data, error } = await db.from("calendar_events").select("*").eq("appointment_id", id).order("seq");
    expect(error).toBeNull();
    return (data ?? []) as LedgerRow[];
  };

  beforeAll(async () => {
    w.tenant = await createTenant(db, label);
    w.tenantId = w.tenant.tenantId;
    await db.from("tenants").update({ timezone: "America/New_York" }).eq("id", w.tenantId);
    w.owner = await createMemberSession(db, w.tenantId, "owner");
    w.staffMember = await createMemberSession(db, w.tenantId, "staff");
    userIds.push(w.owner.userId, w.staffMember.userId);
    expect((await w.owner.client.rpc("business_hours_set", { p_tenant_id: w.tenantId, p_hours: hours })).error).toBeNull();
    const t = await w.owner.client.rpc("appointment_type_save", {
      p_tenant_id: w.tenantId,
      p_type_id: null,
      p_name: "Estimate",
      p_duration_minutes: 60,
      p_buffer_before_minutes: 0,
      p_buffer_after_minutes: 0,
      p_min_lead_minutes: 0,
      p_horizon_days: options.horizonDays ?? 150,
    });
    expect(t.error).toBeNull();
    w.typeId = (t.data as { id: string }).id;
    w.quiesceOthers();
  });

  afterAll(async () => {
    // Leave nothing waiting for the job: a tenant with audit rows cannot be deleted, so its rows are released instead.
    closeOwnerSql();
    releaseTenant(`tenant_id = '${w.tenantId}'`);
    await deleteTenant(db, w.tenantId);
    for (const id of userIds) await db.auth.admin.deleteUser(id);
  });

  w.slot = (hourUtc = 15, minute = 0) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + dayCounter);
    d.setUTCHours(hourUtc, minute, 0, 0);
    return d.toISOString();
  };
  w.nextDay = () => void (dayCounter += 1);
  w.makeEnv = (o = {}) => createEnv(w, o);
  w.row = async (id) => {
    const { data, error } = await db.from("appointments").select("*").eq("id", id).single();
    expect(error).toBeNull();
    return data as Record<string, unknown>;
  };
  w.ledger = rows;
  w.current = async (id) => {
    const cur = (await w.row(id)).current_event as string | null;
    const found = (await rows(id)).find((r) => r.id === cur);
    if (!found) throw new Error("the visit has no current ledger row");
    return found;
  };
  w.age = (minutes) =>
    ownerSql(
      `select set_config('app.appointment_write', 'on', true);
       update public.calendar_events set check_after = check_after - interval '${minutes} minutes',
         unsettled_since = unsettled_since - interval '${minutes} minutes', created_at = created_at - interval '${minutes} minutes'
         where tenant_id = '${w.tenantId}';
       update public.calendar_connections set unavailable_since = unavailable_since - interval '${minutes} minutes' where tenant_id = '${w.tenantId}';`,
    );
  w.ageFast = (minutes) =>
    ownerSqlFast(
      `select set_config('app.appointment_write', 'on', true);
       update public.calendar_events set check_after = check_after - interval '${minutes} minutes',
         unsettled_since = unsettled_since - interval '${minutes} minutes', created_at = created_at - interval '${minutes} minutes'
         where tenant_id = '${w.tenantId}';
       update public.calendar_connections set unavailable_since = unavailable_since - interval '${minutes} minutes' where tenant_id = '${w.tenantId}';`,
    );
  w.waitOver = (id) =>
    ownerSql(
      `select set_config('app.appointment_write', 'on', true);
       update public.calendar_events set check_after = now() - interval '1 second' where appointment_id = '${id}' and check_after is not null;`,
    );
  w.makeDead = async (connectionId, attempts = 3) => {
    const r = await db
      .from("calendar_connections")
      .update({ unavailable_since: new Date(Date.now() - 31 * 60_000).toISOString(), unavailable_count: attempts })
      .eq("id", connectionId);
    expect(r.error).toBeNull();
  };
  w.availability = async (connectionId) => {
    const r = await db.from("calendar_connections").select("status, unavailable_since, unavailable_count").eq("id", connectionId).single();
    expect(r.error).toBeNull();
    return r.data as { status: string; unavailable_since: string | null; unavailable_count: number };
  };
  w.quiesceOthers = () => releaseTenant(`tenant_id <> '${w.tenantId}'`);
  return w;
}

/**
 * Other test files leave rows behind in the shared local database (tenants with audit rows cannot be deleted), and the
 * job works on every tenant, oldest first. This releases every live ledger row of the matching tenants and fails their
 * waiting visits, so a test about the job is about its own visits only.
 */
function releaseTenant(test: string) {
  ownerSql(
    `select set_config('app.appointment_write', 'on', true);
     update public.calendar_events set state = 'released', step_op = null where ${test} and state in ('unknown', 'exists');
     update public.appointments set status = 'failed' where ${test} and status in ('pending_external', 'reconciliation_required');`,
  );
}

export async function hold(w: World, env: Env, staffId: string, startsAt: string, extra: { contactId?: string; holdMinutes?: number } = {}) {
  return ok(await holdVisit(env.deps(), { tenantId: w.tenantId, staffId, appointmentTypeId: w.typeId, startsAt, ...extra }));
}

export async function booked(w: World, env: Env, staffId: string, startsAt: string) {
  const h = await hold(w, env, staffId, startsAt);
  ok(await confirmVisit(env.deps(), w.tenantId, h.id));
  return h.id;
}

export { FakeCalendar };
