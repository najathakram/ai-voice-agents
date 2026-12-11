import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect } from "vitest";
import { confirmVisit, holdVisit, type Deps, type VisitResult } from "@/modules/scheduling/book";
import { type JobOptions, runSchedulingJobs, type SchedulingJobResult } from "@/modules/scheduling/reconcile";
import { FakeCalendar, fakeResolver, type FakeResolver } from "./fake-calendar";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "./local-db";
import { closeOwnerSql, ownerSql, ownerSqlFast } from "./owner-sql";

/**
 * Shared set-up for the scheduling tests: one synthetic tenant with an owner, an appointment type and open hours,
 * a fake calendar world per test group (`makeEnv`), and the owner-SQL helpers that move the database clock (an unsynced
 * visit that has waited 30 minutes, a connection unreachable for half an hour, a backoff that is over). The time helpers
 * move only the columns that exist, so the same helpers run on the engine before and after P26. Nothing here leaves the machine.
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

/** What the visit row says about its copy on the outside calendar (P26). Fields are undefined on an engine without them. */
export interface SyncState {
  status: string;
  gen: number | undefined;
  version: number | undefined;
  synced: number | null | undefined;
  problem: string | null | undefined;
  connectionId: string | null | undefined;
  seenStarts: string | null | undefined;
  seenEnds: string | null | undefined;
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
  /** The visit's sync columns (P26): generation, versions, problem, connection. */
  sync: (id: string) => Promise<SyncState>;
  /** The event id of a visit's generation: the visit uuid without hyphens plus two hex digits. */
  eventId: (id: string, gen?: number) => string;
  /** Shifts every wait, age, backoff and unreachable clock of this tenant back by `minutes` (a statement the API roles may not run). */
  age: (minutes: number) => void;
  /** The same, through one open psql session (for tests that age time many times). */
  ageFast: (minutes: number) => Promise<void>;
  /**
   * The visits of this tenant move `ms` into the past (a visit's day has come) and so does everything in the fake Google;
   * the copy is declared consistent afterwards (the version the move itself caused is marked synced), so a test that
   * needs "the visit's day has passed" is not also about syncing.
   */
  travel: (env: Env, ms: number) => Promise<void>;
  /** Moves the clock so that the visit starts `offsetMs` from now (negative: it started that long ago). */
  travelTo: (env: Env, id: string, offsetMs: number) => Promise<void>;
  /**
   * Lets `minutes` pass on the database clock one minute at a time: each minute ages the clocks by one minute and runs the
   * job once (the job runs every minute in production). Returns every run's result. `between` runs after each job run.
   */
  minutes: (env: Env, minutes: number, between?: (minute: number) => Promise<void> | void) => Promise<SchedulingJobResult[]>;
  /**
   * Sets when a connection's calendar is first listed, `minutes` from now on the database clock. A new connection is first
   * listed 0 to 4 minutes after it was saved (`calendar_connection_save_service` spreads calendars by the hash of the
   * connection id), so a test that needs a listing inside its few simulated minutes pins the moment (P32).
   */
  listIn: (connectionId: string, minutes: number) => Promise<void>;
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
  /** Another world's calendar and resolver: two tenants on the same fake Google (one job serves both). */
  shareWith?: { fake: FakeCalendar; fr: FakeResolver };
}

export type Env = ReturnType<typeof createEnv>;

function createEnv(w: { tenantId: string; owner: Session }, options: EnvOptions) {
  const sameId = options.sameId ?? false;
  const service = options.service ?? db;
  const fake = options.shareWith?.fake ?? new FakeCalendar();
  const fr: FakeResolver =
    options.shareWith?.fr ??
    fakeResolver(fake, {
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
  w.sync = async (id) => {
    const r = await w.row(id);
    return {
      status: r.status as string,
      gen: r.calendar_event_gen as number | undefined,
      version: r.sync_version as number | undefined,
      synced: r.synced_version as number | null | undefined,
      problem: r.sync_problem as string | null | undefined,
      connectionId: r.calendar_connection_id as string | null | undefined,
      seenStarts: r.sync_seen_starts_at as string | null | undefined,
      seenEnds: r.sync_seen_ends_at as string | null | undefined,
    };
  };
  w.eventId = (id, gen = 0) => hexOf(id) + gen.toString(16).padStart(2, "0");
  w.age = (minutes) => ownerSql(ageSql(w.tenantId, minutes));
  w.ageFast = (minutes) => ownerSqlFast(ageSql(w.tenantId, minutes));
  w.travel = async (env, ms) => {
    const sec = Math.round(ms / 1000);
    // The move of the clock is not an edit by anybody: the sync columns come back exactly as they were (the version
    // trigger would otherwise see a time change and bump them).
    await ownerSqlFast(`select set_config('app.appointment_write', 'on', true);
      do $$ begin
        if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'appointments' and column_name = 'synced_version') then
          create temp table _travel on commit drop as select id, sync_version, synced_version, sync_problem, sync_problem_at, sync_seen_starts_at, sync_seen_ends_at, sync_dirty_since
            from public.appointments where tenant_id = '${w.tenantId}';
        end if;
      end $$;
      update public.appointments set starts_at = starts_at - interval '${sec} seconds', ends_at = ends_at - interval '${sec} seconds',
        block_start = block_start - interval '${sec} seconds', block_end = block_end - interval '${sec} seconds',
        hold_expires_at = hold_expires_at - interval '${sec} seconds' where tenant_id = '${w.tenantId}';
      do $$ begin
        if to_regclass('pg_temp._travel') is not null then
          update public.appointments a set sync_version = t.sync_version, synced_version = t.synced_version, sync_problem = t.sync_problem,
            sync_problem_at = t.sync_problem_at, sync_seen_starts_at = t.sync_seen_starts_at, sync_seen_ends_at = t.sync_seen_ends_at,
            sync_dirty_since = t.sync_dirty_since from _travel t where a.id = t.id;
        end if;
      end $$;`);
    env.fake.shift(ms);
  };
  w.travelTo = async (env, id, offsetMs) => {
    const row = await w.row(id);
    await w.travel(env, Math.round(new Date(String(row.starts_at)).getTime() - Date.now() - offsetMs));
  };
  w.minutes = async (env, n, between) => {
    const out: SchedulingJobResult[] = [];
    for (let i = 1; i <= n; i += 1) {
      await w.ageFast(1);
      out.push(await env.job());
      await between?.(i);
    }
    return out;
  };
  w.listIn = (connectionId, minutes) =>
    ownerSqlFast(`update public.calendar_connections set next_reconcile_at = now() + interval '${minutes} minutes' where id = '${connectionId}';`);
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
 * job works on every tenant, oldest first. This lets go of every live copy of the matching tenants and fails their
 * waiting visits, so a test about the job is about its own visits only.
 */
function releaseTenant(test: string) {
  const q = test.replaceAll("'", "''");
  ownerSql(
    `select set_config('app.appointment_write', 'on', true);
     do $$ begin
       if to_regclass('public.calendar_events') is not null then
         execute 'update public.calendar_events set state = ''released'', step_op = null where ${q} and state in (''unknown'', ''exists'')';
       end if;
       if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'appointments' and column_name = 'synced_version') then
         execute 'update public.appointments set synced_version = sync_version, sync_dirty_since = null where ${q} and synced_version is distinct from sync_version';
         execute 'update public.calendar_connections set next_reconcile_at = now() + interval ''1 day'' where ${q}';
       end if;
     end $$;
     update public.appointments set status = 'failed' where ${test} and status in ('pending_external', 'reconciliation_required');`,
  );
}

/** The database clock moved back by `minutes`, for the columns of this tenant that exist on the engine in use. */
function ageSql(tenantId: string, minutes: number): string {
  const m = `interval ''${minutes} minutes''`;
  return `select set_config('app.appointment_write', 'on', true);
    do $$ begin
      if to_regclass('public.calendar_events') is not null then
        execute 'update public.calendar_events set check_after = check_after - ${m}, unsettled_since = unsettled_since - ${m}, created_at = created_at - ${m} where tenant_id = ''${tenantId}''';
      end if;
      if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'appointments' and column_name = 'sync_dirty_since') then
        execute 'update public.appointments set sync_dirty_since = sync_dirty_since - ${m}, next_sync_at = next_sync_at - ${m}, sync_problem_at = sync_problem_at - ${m} where tenant_id = ''${tenantId}''';
        execute 'update public.calendar_connections set next_reconcile_at = next_reconcile_at - ${m}, sync_backoff_until = sync_backoff_until - ${m} where tenant_id = ''${tenantId}''';
      end if;
    end $$;
    update public.calendar_connections set unavailable_since = unavailable_since - interval '${minutes} minutes' where tenant_id = '${tenantId}';`;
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
