import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { releaseEvent, type Deps } from "@/modules/scheduling/book";
import type { FakeCalendar } from "./fake-calendar";
import {
  checkBegin,
  checkDrain,
  checkEvery,
  checkInv2,
  checkPresentLate,
  EDGES_NONE,
  hexOf,
  isLive,
  ms,
  releaseCandidates,
  releaseShouldSucceed,
  type ConnRow,
  type DrainCtx,
  type Edges,
  type Evidence,
  type ExpectedVisit,
  type RowX,
  type Snap,
  type StepCtx,
  type VisitRow,
} from "./model-invariants";
import { ownerSql, ownerSqlFast } from "./owner-sql";
import { db, type Env, type World } from "./scheduling-world";

/**
 * The real side of the S2 model test (tests/integration/scheduling-model.test.ts): one run is one set of fresh people
 * (Alice and Bob with calendars, Carol without), the real engine against the local stack, and the fake calendar behind the
 * call budget. It keeps the "world facts" the safety rules need (what begin handed out, which records landed, which
 * writes are still in flight) and checks the per-call rules (INV-2, INV-12, begin and present_late) on every RPC through a
 * recording proxy. Nothing leaves the machine; every id and number is synthetic.
 */

export type Key = "a" | "b" | "c";
export const KEYS: readonly Key[] = ["a", "b", "c"];
export const CALENDAR_KEYS: readonly Key[] = ["a", "b"];

/** Faults that are not the fake calendar's own: the RPC side of a lost answer or a record that never arrives. */
export interface RpcFaults {
  /** The next N `calendar_event_record_service` calls are never sent (the process died before them). */
  dropRecords: number;
  /** The next N calls of the named RPC run and commit, and the client gets a network error instead of the answer. */
  lostAnswers: Map<string, number>;
}

const NETWORK = { message: "network: connection reset", code: "NETWORK" };

type Rpc = { data: unknown; error: { code?: string | null; message?: string } | null };
type Json = Record<string, unknown>;

const TABLES = ["appointments", "calendar_events", "calendar_connections", "appointment_claims"];
let columns: Set<string> | null = null;
/** "table.column" of the tables the model moves in time; read once per process (one docker call). */
function knownColumns(): Set<string> {
  if (!columns) {
    const list = ownerSql(
      `select table_name || '.' || column_name from information_schema.columns where table_schema = 'public' and table_name in (${TABLES.map((t) => `'${t}'`).join(", ")})`,
    );
    columns = new Set(list.split(/\s+/).filter(Boolean));
  }
  return columns;
}

export class Real {
  readonly env: Env;
  readonly fake: FakeCalendar;
  readonly staff: Record<Key, string>;
  /** Every connection id this run ever made (for the drain's `setUnavailable` off). */
  readonly connections = new Set<string>();
  readonly evidence: Evidence & { createsHandedOut: Map<string, number>; noAccessCreates: Map<string, number> } = {
    createsHandedOut: new Map(),
    noAccessCreates: new Map(),
  };
  /** INV-10: event key -> the fake's counter at the moment a release was accepted. */
  readonly armed = new Map<string, number>();
  readonly faults: RpcFaults = { dropRecords: 0, lostAnswers: new Map() };
  /** Violations the proxies saw since the last `afterEach`. */
  violations: string[] = [];
  /** `busy` from a function that may not answer it is a violation, except in commands that make claims collide on purpose. */
  busyAllowed = false;
  /** begin's answer is checked against the row as it stood just before (only meaningful when nothing else runs). */
  strictBegin = true;
  /** What the last command's records did (see StepCtx). */
  private noAccessCreate = new Set<string>();
  private definiteWrite = new Set<string>();
  private getAnswered = new Set<string>();
  /** Total shift of this command's ticks. */
  shiftMs = 0;
  private before: Snap | null = null;
  private claimsMode: "table" | "appointments" | "none" | null = null;
  readonly userDeps: Deps;
  readonly serviceClient: SupabaseClient;
  /** The step ids of this run, for the sql that touches only its people. */
  private readonly staffIds: string[];

  private constructor(readonly w: World, env: Env, staff: Record<Key, string>, serviceProxy: SupabaseClient, userProxy: SupabaseClient) {
    this.env = env;
    this.fake = env.fake;
    this.staff = staff;
    this.staffIds = KEYS.map((k) => staff[k]);
    this.serviceClient = serviceProxy;
    this.userDeps = { user: userProxy, service: serviceProxy, resolve: env.fr.resolver };
  }

  /** One fresh set of people and a fresh fake calendar. */
  static async create(w: World): Promise<Real> {
    // Other tests of the file (and runs before this one) leave visits in the tenant; the job works on every visit of a
    // tenant, so this run starts from a tenant with nothing live in it.
    await ownerSqlFast(`
      select set_config('app.appointment_write', 'on', true);
      update public.calendar_events set state = 'released', step_op = null where tenant_id = '${w.tenantId}' and state in ('unknown', 'exists');
      update public.appointments set status = 'cancelled', hold_expires_at = null, settle_token = null, settle_until = null
        where tenant_id = '${w.tenantId}' and status in ('held', 'pending_external', 'reconciliation_required', 'confirmed');
    `);
    let self: Real | null = null;
    const service = Real.proxy(db, () => self!);
    const user = Real.proxy(w.owner.client, () => self!);
    const env = w.makeEnv({ budgetMs: 120, health: true, service });
    const staff = { a: await env.newStaff(true), b: await env.newStaff(true), c: await env.newStaff(false) };
    self = new Real(w, env, staff, service, user);
    for (const id of env.connIds.values()) self.connections.add(id);
    knownColumns();
    return self;
  }

  // ------------------------------------------------------------------------------------------------ rpc proxy

  private static proxy(client: SupabaseClient, real: () => Real): SupabaseClient {
    return new Proxy(client, {
      get(target, prop) {
        if (prop !== "rpc") {
          const v = Reflect.get(target, prop, target) as unknown;
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        }
        return (name: string, args?: object) => real().rpc(target, name, (args ?? {}) as Json);
      },
    });
  }

  private async rowOf(id: unknown): Promise<RowX | null> {
    if (typeof id !== "string") return null;
    const r = await db.from("calendar_events").select("*").eq("id", id).maybeSingle();
    return (r.data as RowX | null) ?? null;
  }

  private async rpc(target: SupabaseClient, name: string, args: Json): Promise<Rpc> {
    const preRow = name === "calendar_event_begin_service" || name === "calendar_event_record_service" ? await this.rowOf(args.p_row_id) : null;
    const preStatus =
      name === "calendar_event_record_service" && preRow
        ? (((await db.from("appointments").select("status").eq("id", preRow.appointment_id).maybeSingle()).data as { status: string } | null)?.status ?? null)
        : null;
    if (name === "calendar_event_record_service" && this.faults.dropRecords > 0) {
      this.faults.dropRecords -= 1;
      return { data: null, error: NETWORK };
    }
    const res = (await target.rpc(name, args)) as Rpc;
    await this.after(name, args, res, preRow, preStatus);
    const lost = this.faults.lostAnswers.get(name) ?? 0;
    if (lost > 0) {
      this.faults.lostAnswers.set(name, lost - 1);
      return { data: null, error: NETWORK };
    }
    return res;
  }

  private async after(name: string, args: Json, res: Rpc, pre: RowX | null, preStatus: string | null): Promise<void> {
    const data = res.data as Json | null;
    // INV-12: no answer is caused by a deadlock or a serialization failure, and `busy` only comes from a release (R6).
    if (res.error?.code === "40P01" || res.error?.code === "40001") this.violations.push(`INV-12: ${name} failed with ${res.error.code}`);
    if (!res.error && data && data.error === "busy" && name !== "calendar_event_release" && !this.busyAllowed) this.violations.push(`INV-12: ${name} answered busy`);
    if (res.error || (data && typeof data.error === "string")) return;
    if (name === "calendar_event_begin_service") {
      const action = typeof data?.action === "string" ? data.action : undefined;
      if (action === "create" && pre) this.evidence.createsHandedOut.set(pre.id, (this.evidence.createsHandedOut.get(pre.id) ?? 0) + 1);
      if (this.strictBegin) this.violations.push(...checkBegin(pre, action, Date.now()));
    }
    if (name === "calendar_event_record_service" && pre) {
      const op = String(args.p_op);
      const answer = String(args.p_answer);
      if (op === "create" && answer === "no_access") {
        this.noAccessCreate.add(pre.id);
        this.evidence.noAccessCreates.set(pre.id, (this.evidence.noAccessCreates.get(pre.id) ?? 0) + 1);
      }
      if (["create", "patch", "delete"].includes(op) && ["present", "absent", "refused", "present_late"].includes(answer)) this.definiteWrite.add(pre.id);
      if (op === "get" && ["present", "absent"].includes(answer)) this.getAnswered.add(pre.id);
      if (answer === "present_late") {
        const after = await this.rowOf(pre.id);
        this.violations.push(...checkPresentLate({ op, seenStart: (args.p_seen_starts_at as string | null) ?? null, seenEnd: (args.p_seen_ends_at as string | null) ?? null }, true, after, Date.now()));
      }
      // INV-2: the visit became confirmed by this record: the calendar must hold the current row's event with the visit's times.
      if (data?.status === "confirmed" && (preStatus === "pending_external" || preStatus === "reconciliation_required")) {
        const v = (await db.from("appointments").select("id, starts_at, ends_at, current_event").eq("id", pre.appointment_id).maybeSingle()).data as
          | { id: string; starts_at: string; ends_at: string; current_event: string | null }
          | null;
        const cur = v ? await this.rowOf(v.current_event) : null;
        const event = cur ? this.fake.event(cur.calendar_id, cur.event_id) : undefined;
        if (v) {
          const found = checkInv2(v, cur, event);
          if (found) this.violations.push(found);
        }
      }
    }
  }

  // ------------------------------------------------------------------------------------------------ reads

  async snapshot(): Promise<Snap> {
    const visitsRes = await db
      .from("appointments")
      .select("id, staff_id, status, starts_at, ends_at, hold_expires_at, finished_at, current_event")
      .in("staff_id", this.staffIds);
    const visits = (visitsRes.data ?? []) as VisitRow[];
    const ids = visits.map((v) => v.id);
    const rows = ids.length ? (((await db.from("calendar_events").select("*").in("appointment_id", ids).order("seq")).data ?? []) as RowX[]) : [];
    const conns = (((await db.from("calendar_connections").select("id, staff_id, status, unavailable_since, unavailable_count").in("staff_id", this.staffIds)).data ?? []) as ConnRow[]);
    const calendar = new Map<string, string>();
    for (const v of visits) {
      const s = await db.rpc("appointment_state_service", { p_tenant_id: this.w.tenantId, p_id: v.id });
      const c = (s.data as Json | null)?.calendar;
      calendar.set(v.id, typeof c === "string" ? c : "none");
    }
    return { visits, rows, conns, claims: await this.readClaims(ids), calendar, nowMs: Date.now() };
  }

  private async readClaims(ids: string[]): Promise<Snap["claims"]> {
    if (ids.length === 0) return [];
    if (this.claimsMode !== "appointments") {
      const t = await db.from("appointment_claims").select("*").in("appointment_id", ids);
      if (!t.error) {
        this.claimsMode = "table";
        return ((t.data ?? []) as Json[]).flatMap((c) => {
          const until = ms(String(c.until ?? c.settle_until ?? c.claimed_until ?? ""));
          return until === null ? [] : [{ appointmentId: String(c.appointment_id), untilMs: until }];
        });
      }
    }
    this.claimsMode = "appointments";
    const a = await db.from("appointments").select("id, settle_until").in("id", ids);
    if (a.error) return [];
    return ((a.data ?? []) as Array<{ id: string; settle_until: string | null }>).flatMap((c) => {
      const until = ms(c.settle_until);
      return until === null ? [] : [{ appointmentId: c.id, untilMs: until }];
    });
  }

  // ------------------------------------------------------------------------------------------------ time

  /** Moves every clock of this run's data back by `by` milliseconds (spec section 6, `tick`), then lets due late writes land. */
  async tick(by: number): Promise<void> {
    const cols = knownColumns();
    const iv = `interval '${Math.round(by)} milliseconds'`;
    const shift = (table: string, names: string[]) => names.filter((c) => cols.has(`${table}.${c}`)).map((c) => `${c} = ${c} - ${iv}`).join(", ");
    const ids = this.staffIds.map((s) => `'${s}'`).join(", ");
    const mine = `(select id from public.appointments where staff_id in (${ids}))`;
    const apptSet = shift("appointments", ["starts_at", "ends_at", "block_start", "block_end", "hold_expires_at", "finished_at", "settle_until"]);
    const evSet = shift("calendar_events", ["sent_at", "check_after", "unsettled_since", "created_at", "seen_starts_at", "seen_ends_at", "step_until", "release_refused_at"]);
    const claimCol = ["until", "settle_until", "claimed_until"].find((c) => cols.has(`appointment_claims.${c}`));
    await ownerSqlFast(`
      select set_config('app.appointment_write', 'on', true);
      do $$
      declare r record;
      begin
        for r in select id from public.appointments where staff_id in (${ids}) order by block_start loop
          update public.appointments set ${apptSet} where id = r.id;
        end loop;
      end $$;
      update public.calendar_events set ${evSet} where appointment_id in ${mine};
      update public.calendar_connections set unavailable_since = unavailable_since - ${iv} where staff_id in (${ids});
      ${claimCol ? `update public.appointment_claims set ${claimCol} = ${claimCol} - ${iv} where appointment_id in ${mine};` : ""}
    `);
    this.fake.shift(by);
    this.shiftMs += by;
    this.fake.landDue();
  }

  // ------------------------------------------------------------------------------------------------ per command

  beginStep(): Promise<Snap> {
    this.shiftMs = 0;
    this.noAccessCreate = new Set();
    this.definiteWrite = new Set();
    this.getAnswered = new Set();
    this.violations = [];
    return this.snapshot().then((s) => (this.before = s));
  }

  clearFaults(): void {
    this.fake.clearFaults();
    this.faults.dropRecords = 0;
    this.faults.lostAnswers.clear();
    this.env.fr.failNextLookups(0);
    this.fake.beforeWrite = undefined;
    this.fake.beforeGet = undefined;
    this.busyAllowed = false;
    this.strictBegin = true;
  }

  /** The per-command checks (INV-1, 3, 6, 8, 9, 10, status flow, L5) plus what the proxies saw. Returns the violations. */
  async endStep(expected: readonly ExpectedVisit[], edges: Edges = EDGES_NONE): Promise<{ after: Snap; violations: string[] }> {
    const after = await this.snapshot();
    const ctx: StepCtx = { shiftMs: this.shiftMs, nowMs: after.nowMs, noAccessCreate: this.noAccessCreate, definiteWrite: this.definiteWrite, getAnswered: this.getAnswered };
    const found = [...this.violations, ...checkEvery(this.before ?? after, after, this.fake, expected, ctx, this.evidence, this.armed, edges)];
    this.violations = [];
    this.before = after;
    return { after, violations: found };
  }

  /** Arms INV-10 for a released row: from now on no write to that event may be sent or land. */
  arm(row: Pick<RowX, "calendar_id" | "event_id">): void {
    this.armed.set(`${row.calendar_id}|${row.event_id}`, this.fake.mark());
  }

  // ------------------------------------------------------------------------------------------------ drain

  /** spec section 1: faults cleared, every connection usable in the fake, late writes land, 31 minutes pass, the job runs every 3 minutes. */
  async drain(ctx: DrainCtx): Promise<string[]> {
    const out: string[] = [];
    this.clearFaults();
    for (const conn of this.connections) this.env.fr.setUnavailable(conn, false);
    this.fake.landAll();
    await this.tick(31 * 60_000);
    let settled = false;
    let lastRun = "";
    for (let run = 1; run <= 12; run += 1) {
      const r = await this.env.job({ maxRows: 100 });
      lastRun = JSON.stringify({ steps: r.steps, flagged: r.flagged, agedOut: r.agedOut, skipped: r.skipped });
      if (r.errors > 0) out.push(`L2: the job reported ${r.errors} error(s) during the drain`);
      if (r.steps.booking + r.steps.upkeep + r.steps.adopt + r.flagged + r.agedOut === 0 && !r.skipped) {
        settled = true;
        break;
      }
      await this.tick(3 * 60_000);
    }
    if (!settled) out.push(`L2: the drain did not settle within 12 job runs (the last run did ${lastRun})`);
    const snap = await this.snapshot();
    out.push(...checkDrain(snap, this.fake, ctx));
    out.push(...(await this.checkRelease(snap)));
    // The drain moved things too: the per-command rules still hold across it.
    return out;
  }

  /** INV-11: every visit that reads needs_person and is not pending_external has a row one release by an owner succeeds on. */
  private async checkRelease(snap: Snap): Promise<string[]> {
    const out: string[] = [];
    for (const v of snap.visits) {
      if (snap.calendar.get(v.id) !== "needs_person" || v.status === "pending_external") continue;
      const candidates = releaseCandidates(snap, v.id);
      let done = false;
      const tried: string[] = [];
      for (const rowId of candidates) {
        const r = await releaseEvent(this.userDeps, this.w.tenantId, rowId);
        if (r.ok) {
          done = true;
          const row = snap.rows.find((x) => x.id === rowId);
          if (row) this.arm(row);
          break;
        }
        tried.push(`${rowId.slice(0, 8)}: ${r.code}`);
      }
      if (!done) out.push(`INV-11: visit ${v.id.slice(0, 8)} reads needs_person after the drain and no release succeeds (${candidates.length ? tried.join(", ") : "it has no row a release could take"})`);
    }
    return out;
  }

  // ------------------------------------------------------------------------------------------------ helpers for commands

  /** Rows of one visit that a release could take right now, with whether the spec says it should succeed. */
  releasePlan(snap: Snap): Array<{ row: RowX; verdict: { ok: boolean; why: string } }> {
    const out: Array<{ row: RowX; verdict: { ok: boolean; why: string } }> = [];
    for (const v of snap.visits)
      for (const id of releaseCandidates(snap, v.id)) {
        const row = snap.rows.find((r) => r.id === id);
        if (row) out.push({ row, verdict: releaseShouldSucceed(snap, id) });
      }
    return out;
  }

  /** A person changed or deleted the visit's event in Google. Returns the row it hit, or null when there is none to hit. */
  personEdit(snap: Snap, visitId: string, how: "delete" | "move"): RowX | null {
    const v = snap.visits.find((x) => x.id === visitId);
    const row = v ? snap.rows.find((r) => r.id === v.current_event && isLive(r)) : undefined;
    if (!v || !row) return null;
    const event = this.fake.event(row.calendar_id, row.event_id);
    if (!event) return null;
    if (how === "delete") this.fake.remove(row.calendar_id, row.event_id);
    else {
      event.startsAt = new Date(Date.parse(event.startsAt) + 3 * 3600_000).toISOString();
      event.endsAt = new Date(Date.parse(event.endsAt) + 3 * 3600_000).toISOString();
    }
    return row;
  }

  /** Lets go of everything this run left live (rows released, open visits cancelled), so the tenant can be deleted and the next run's job does not work on this run's visits. */
  async dispose(): Promise<void> {
    const ids = this.staffIds.map((s) => `'${s}'`).join(", ");
    await ownerSqlFast(`
      select set_config('app.appointment_write', 'on', true);
      update public.calendar_events set state = 'released', step_op = null
        where appointment_id in (select id from public.appointments where staff_id in (${ids})) and state in ('unknown', 'exists');
      update public.appointments set status = 'cancelled', hold_expires_at = null, settle_token = null, settle_until = null
        where staff_id in (${ids}) and status in ('held', 'pending_external', 'reconciliation_required', 'confirmed');
    `);
  }
}

export const newKey = () => `model-${randomUUID().slice(0, 12)}`;
export { hexOf };
