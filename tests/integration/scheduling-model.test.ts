/**
 * Scheduling model test (S2 step B, spec S2-spec.md section 6): fast-check `fc.commands` over the real engine, the local
 * Supabase stack and the fake calendar. A model of the visits (staff, times, status, person edits) decides what each
 * command must answer; after every command the database and the calendar are read and the safety rules INV-1, 2, 3, 6, 8,
 * 9, 10, 12 and the status edges are checked; after a drain (spec section 1) INV-4, 7, 11 and the liveness rules L1 to L4.
 *
 * Two kinds of test live here:
 *  - the NAMED HISTORIES: fixed command lists that must fail on the engine of fix/s2 (39c5146) and pass on the fixed one
 *    (F1, the 5xx create, the three INV-4 histories, F2, F3, INV-10 twice, R7, the late patch that is overtaken);
 *  - the random run (`fc.assert` over `fc.commands`), sized by MODEL_RUNS and MODEL_BUDGET_MS.
 *
 * Replay: MODEL_SEED=<seed> alone re-runs the whole search. To replay one shrunk case set MODEL_SEED, MODEL_PATH (the
 * "path" fast-check prints) and MODEL_REPLAY (the replayPath inside the counterexample); a failure prints all three.
 * The model's visit STATUS is read back from the database after every command (the engine decides pending, confirmed,
 * rr or failed from provider answers), so what the model predicts independently is: slot availability and overlap, the
 * times and staff of every accepted move, what a request that was accepted must answer (R11, R12), release (R5, R6),
 * and finish and undo. Everything else is checked as an invariant over the database and the calendar.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cancelVisit, confirmVisit, finishVisit, holdVisit, moveVisit, resolveVisit, releaseEvent, claimVisit, releaseVisit, syncVisit, type VisitResult } from "@/modules/scheduling/book";
import type { Fault as FakeFault, Operation } from "../support/fake-calendar";
import {
  deadByUnavailability,
  EDGES_CANCEL,
  EDGES_CONFIRM,
  EDGES_FINISH,
  EDGES_JOB,
  EDGES_NONE,
  EDGES_RESOLVE,
  isConverged,
  mergeEdges,
  ms,
  type Edges,
  type ExpectedVisit,
  type Snap,
  type Status,
} from "../support/model-invariants";
import { CALENDAR_KEYS, KEYS, newKey, Real, type Key } from "../support/model-real";
import { booked, db, defineWorld, hold } from "../support/scheduling-world";

const w = defineWorld("sched-model", { firstDay: 5 });

const HOUR = 3_600_000;
const DAY_MS = 24 * HOUR;
const HALF_MS = HOUR / 2;
const SETTLE = 120_000;
const GUARD = 120_000;

const RUNS = Number(process.env.MODEL_RUNS ?? 40);
const BUDGET_MS = Number(process.env.MODEL_BUDGET_MS ?? 55_000);
const SHRINK_MS = Number(process.env.MODEL_SHRINK_MS ?? 35_000);
const SEED = process.env.MODEL_SEED ? Number(process.env.MODEL_SEED) : Date.now() % 2_147_483_647;
const PATH = process.env.MODEL_PATH;
/** The `replayPath` that fast-check prints inside the counterexample: `fc.commands` needs it as well as the path to replay a shrunk sequence. */
const REPLAY = process.env.MODEL_REPLAY;

// ------------------------------------------------------------------------------------------------ the model

const LIVE: readonly Status[] = ["held", "pending_external", "confirmed", "reconciliation_required"];

interface MVisit {
  id: string;
  staff: Key;
  startMs: number;
  endMs: number;
  status: Status;
  finishedMs: number | null;
}

export class Model {
  visits: MVisit[] = [];
  /** Rows a person changed or deleted in Google since they last converged (INV-4 and INV-7 skip them). */
  edited = new Set<string>();
  /** Visits whose current row may be null by R9 (no connection when confirmed or last moved, or Keep with a null current). */
  nullOk = new Set<string>();
  connected: Record<Key, boolean> = { a: true, b: true, c: false };
  history: string[] = [];
  /** Visits whose new status the spec leaves to the provider's answers this command (read from the database); all others are predicted. */
  private openIds = new Set<string>();
  private openAll = false;
  openStatus(...ids: string[]): void {
    for (const id of ids) this.openIds.add(id);
  }
  openAllStatus(): void {
    this.openAll = true;
  }
  newStep(): void {
    this.openIds.clear();
    this.openAll = false;
  }

  live = (v: MVisit) => LIVE.includes(v.status);
  byStatus = (...s: Status[]) => this.visits.filter((v) => s.includes(v.status));
  /** A slot is free for a staff member when no live visit of theirs starts less than an hour from it. */
  free(staff: Key, startMs: number, except?: string): boolean {
    return !this.visits.some((v) => v.id !== except && v.staff === staff && this.live(v) && Math.abs(v.startMs - startMs) < HOUR);
  }
  expected(r: Real): ExpectedVisit[] {
    return this.visits.map((v) => ({ id: v.id, staffId: r.staff[v.staff], startMs: v.startMs, endMs: v.endMs }));
  }
  shift(by: number): void {
    for (const v of this.visits) {
      v.startMs -= by;
      v.endMs -= by;
      if (v.finishedMs !== null) v.finishedMs -= by;
    }
  }
  /**
   * Compares the database with the status the model predicted. Only the statuses the spec leaves to the provider's answers
   * (confirm, the job, a tick, the drain) are read from the database, and then only along the edges the command may follow.
   */
  reconcile(snap: Snap): string[] {
    const out: string[] = [];
    for (const v of this.visits) {
      const db = snap.visits.find((x) => x.id === v.id);
      if (!db) continue;
      if (this.openAll || this.openIds.has(v.id)) v.status = db.status;
      else if (db.status !== v.status) {
        out.push(`status: visit ${v.id.slice(0, 8)} is ${db.status} in the database, the model says ${v.status}`);
        v.status = db.status;
      }
    }
    return out;
  }
  /** A person's edit is forgotten once the engine has put the event right again. */
  pruneEdited(snap: Snap, r: Real): void {
    for (const id of [...this.edited]) {
      const row = snap.rows.find((x) => x.id === id);
      const visit = row ? snap.visits.find((x) => x.id === row.appointment_id) : undefined;
      const event = row ? r.fake.event(row.calendar_id, row.event_id) : undefined;
      if (!row || !visit || row.state === "gone" || row.state === "released") this.edited.delete(id);
      else if (isConverged(visit, row) && event && ms(event.startsAt) === ms(visit.starts_at) && ms(event.endsAt) === ms(visit.ends_at)) this.edited.delete(id);
    }
  }
}

function slotMs(day: number, half: number): number {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() + day * DAY_MS + 13 * HOUR + half * HALF_MS;
}
const iso = (n: number) => new Date(n).toISOString();

// ------------------------------------------------------------------------------------------------ faults

export type Fault =
  | { t: "fake"; op: Operation; f: FakeFault }
  | { t: "drop" }
  | { t: "lost"; rpc: string }
  | { t: "lookupDown" }
  /** A person moves the event to these times just before the next lookup (so a 5xx patch's lookup shows the sent times: present_late, R2). */
  | { t: "sentOnGet"; startMs: number };

const faultText = (f: Fault): string => (f.t === "fake" ? `${f.op}:${f.f}` : f.t === "lost" ? `lost:${f.rpc}` : f.t === "sentOnGet" ? "sentOnGet" : f.t);

function applyFaults(r: Real, faults: readonly Fault[]): void {
  for (const f of faults) {
    if (f.t === "fake") r.fake.failNext(f.op, f.f);
    else if (f.t === "drop") r.faults.dropRecords += 1;
    else if (f.t === "lost") r.faults.lostAnswers.set(f.rpc, (r.faults.lostAnswers.get(f.rpc) ?? 0) + 1);
    else if (f.t === "sentOnGet") {
      const { startMs } = f;
      r.fake.beforeGet = (calendarId, eventId) => {
        const event = r.fake.event(calendarId, eventId);
        if (event) {
          event.startsAt = new Date(startMs).toISOString();
          event.endsAt = new Date(startMs + HOUR).toISOString();
        }
        r.fake.beforeGet = undefined;
      };
    }
    else r.env.fr.failNextLookups(1);
  }
}

const fake = (op: Operation, f: FakeFault): Fault => ({ t: "fake", op, f });
const DROP: Fault = { t: "drop" };
const lost = (rpc: string): Fault => ({ t: "lost", rpc });

const faultArb = (ops: ReadonlyArray<Fault>): fc.Arbitrary<Fault[]> => fc.array(fc.constantFrom(...ops), { maxLength: 2 });
const WRITE_FAULTS: Fault[] = [
  fake("create", "late_timeout"),
  fake("create", "late_5xx"),
  fake("create", "timeout_never"),
  fake("create", "unknown_after_apply"),
  fake("create", "unknown_before_apply"),
  fake("create", "rate_limited"),
  fake("create", "failed"),
  fake("create", "abort_before_send"),
  fake("get", "unknown_before_apply"),
  fake("get", "timeout_never"),
  DROP,
  { t: "lookupDown" },
  lost("calendar_event_begin_service"),
  lost("calendar_event_record_service"),
];
const MOVE_FAULTS: Fault[] = [
  fake("patch", "late_timeout"),
  fake("patch", "late_5xx"),
  fake("patch", "timeout_never"),
  fake("patch", "unknown_after_apply"),
  fake("patch", "failed"),
  fake("create", "late_timeout"),
  fake("create", "failed"),
  fake("delete", "late_5xx"),
  fake("delete", "late_timeout"),
  fake("delete", "forbidden"),
  fake("get", "timeout_never"),
  DROP,
  lost("appointment_move"),
  lost("calendar_event_record_service"),
];
const CANCEL_FAULTS: Fault[] = [fake("delete", "late_5xx"), fake("delete", "late_timeout"), fake("delete", "forbidden"), DROP, lost("appointment_cancel"), lost("calendar_event_record_service")];
const JOB_FAULTS: Fault[] = [
  fake("create", "late_timeout"),
  fake("patch", "late_5xx"),
  fake("delete", "late_5xx"),
  fake("delete", "late_timeout"),
  fake("delete", "forbidden"),
  fake("get", "timeout_never"),
  DROP,
  { t: "lookupDown" },
];

// ------------------------------------------------------------------------------------------------ commands

abstract class Cmd implements fc.AsyncCommand<Model, Real, false> {
  constructor(readonly faults: readonly Fault[] = []) {}
  protected abstract label(): string;
  /** The model-only precondition. */
  protected abstract allowed(m: Model): boolean;
  /** Runs the command, returns what the answer or the database showed that the spec forbids. */
  protected abstract exec(m: Model, r: Real): Promise<string[]>;
  /** The status edges this command may follow (spec section 2); anything else is a violation. */
  protected edges(): Edges {
    return EDGES_NONE;
  }
  /** Faults and effects that need the model before the run (default none). */
  toString(): string {
    return this.faults.length ? `${this.label()} [${this.faults.map(faultText).join(", ")}]` : this.label();
  }
  check(m: Readonly<Model>): boolean {
    return this.allowed(m as Model);
  }
  async run(m: Model, r: Real): Promise<void> {
    m.history.push(this.toString());
    m.newStep();
    await r.beginStep();
    applyFaults(r, this.faults);
    let problems: string[];
    try {
      problems = await this.exec(m, r);
    } finally {
      r.clearFaults();
    }
    const { after, violations } = await r.endStep(m.expected(r), this.edges());
    const statusProblems = m.reconcile(after);
    m.pruneEdited(after, r);
    const all = [...problems, ...statusProblems, ...violations];
    if (all.length > 0) throw new Error(`${this.toString()} broke the spec:\n  ${all.join("\n  ")}\nhistory: ${m.history.join(" -> ")}`);
  }
}

const pick = <T>(list: T[], idx: number): T => list[idx % list.length]!;

/** The caller's answer must equal what the database shows at the end (spec section 6, R11, R12). */
function compareAnswer(res: VisitResult, snap: Snap, id: string): string[] {
  const db = snap.visits.find((v) => v.id === id);
  if (!db) return [`the visit ${id.slice(0, 8)} is not in the database`];
  const out: string[] = [];
  const cal = snap.calendar.get(id);
  if (res.ok) {
    if (res.status !== db.status) out.push(`R12: the answer says ${res.status}, the database ${db.status}`);
    if (res.staffId !== db.staff_id) out.push("R12: the answer's staff differs from the database's");
    if (ms(res.startsAt) !== ms(db.starts_at) || ms(res.endsAt) !== ms(db.ends_at)) out.push(`R12: the answer says ${res.startsAt}, the database ${db.starts_at}`);
    if (db.status !== "held" && res.calendar !== cal) out.push(`R12: the answer's calendar is ${res.calendar}, the database reads ${cal}`);
  } else if (res.status && res.status !== db.status) out.push(`R11: the answer says status ${res.status}, the database ${db.status}`);
  return out;
}

/** hold, then confirm, with the answers R11 and R12 require. `book` is ok only when the visit is confirmed (visitState). */
async function confirmChecked(m: Model, r: Real, mv: MVisit, afterConfirm?: () => void): Promise<string[]> {
  m.openStatus(mv.id); // confirmed, pending, rr or failed: the provider's answers decide (R12), within the limits checked below
  const pre = await r.snapshot();
  const res = await confirmVisit(r.userDeps, w.tenantId, mv.id);
  afterConfirm?.();
  const snap = await r.snapshot();
  const db = snap.visits.find((v) => v.id === mv.id);
  const out = compareAnswer(res, snap, mv.id);
  if (!db) return out;
  if (!m.connected[mv.staff]) {
    m.nullOk.add(mv.id);
    if (db.status !== "confirmed") out.push(`confirm with no calendar must confirm at once (R9), the visit is ${db.status}`);
  }
  // Book's postcondition (spec section 6): rr only if the person's connection was already dead when the confirm ran.
  const conn = pre.conns.find((c) => c.staff_id === r.staff[mv.staff]);
  if (db.status === "reconciliation_required" && !(conn && deadByUnavailability(conn, pre.nowMs))) out.push("confirm ended reconciliation_required although the connection was not dead when it ran");
  if (res.ok) {
    if (db.status !== "confirmed") out.push(`R12: confirm answered ok but the visit is ${db.status}`);
    if (!m.connected[mv.staff] && (db.current_event !== null || res.calendar !== "none")) out.push(`confirm with no calendar must be confirmed at once with no current row (R9), got ${res.calendar}`);
  } else if (res.code === "calendar_unavailable") {
    if (db.status !== "pending_external" && db.status !== "reconciliation_required") out.push(`calendar_unavailable but the visit is ${db.status}`);
  } else if (res.code === "calendar_failed") {
    if (db.status !== "failed") out.push(`calendar_failed but the visit is ${db.status}`);
  } else if (res.code === "busy" && db.status !== "held") out.push(`confirm answered busy (nobody else holds the claim) and the visit is ${db.status}`);
  else if (res.code === "busy") out.push("confirm answered busy although nothing else was running (claim-busy only)");
  else out.push(`confirm answered ${res.code}, which nothing in this run explains (visit ${db.status})`);
  return out;
}

class HoldCmd extends Cmd {
  constructor(readonly staff: Key, readonly day: number, readonly half: number) {
    super();
  }
  protected label = () => `hold(${this.staff}, d${this.day}.${this.half})`;
  protected allowed = () => true;
  protected async exec(m: Model, r: Real) {
    const startMs = slotMs(this.day, this.half);
    const expectFree = m.free(this.staff, startMs);
    const res = await holdVisit(r.userDeps, { tenantId: w.tenantId, staffId: r.staff[this.staff], appointmentTypeId: w.typeId, startsAt: iso(startMs), holdMinutes: 1440, idempotencyKey: newKey() });
    if (res.ok) {
      m.visits.push({ id: res.id, staff: this.staff, startMs, endMs: startMs + HOUR, status: "held", finishedMs: null });
      return expectFree ? [] : ["hold succeeded on a slot another live visit of the same person overlaps"];
    }
    return expectFree || res.code !== "slot_taken" ? [`hold answered ${res.code} on a ${expectFree ? "free" : "taken"} slot`] : [];
  }
}

class BookCmd extends Cmd {
  constructor(readonly staff: Key, readonly day: number, readonly half: number, faults: readonly Fault[] = []) {
    super(faults);
  }
  protected label = () => `book(${this.staff}, d${this.day}.${this.half})`;
  protected allowed = () => true;
  protected edges = () => EDGES_CONFIRM;
  protected async exec(m: Model, r: Real) {
    const startMs = slotMs(this.day, this.half);
    const expectFree = m.free(this.staff, startMs);
    const held = await holdVisit(r.userDeps, { tenantId: w.tenantId, staffId: r.staff[this.staff], appointmentTypeId: w.typeId, startsAt: iso(startMs), holdMinutes: 1440, idempotencyKey: newKey() });
    if (!held.ok) return expectFree || held.code !== "slot_taken" ? [`hold answered ${held.code} on a ${expectFree ? "free" : "taken"} slot`] : [];
    if (!expectFree) return ["hold succeeded on a slot another live visit of the same person overlaps"];
    const mv: MVisit = { id: held.id, staff: this.staff, startMs, endMs: startMs + HOUR, status: "held", finishedMs: null };
    m.visits.push(mv);
    return confirmChecked(m, r, mv);
  }
}

class ConfirmCmd extends Cmd {
  constructor(readonly idx: number, faults: readonly Fault[] = []) {
    super(faults);
  }
  protected label = () => `confirm(#${this.idx})`;
  protected allowed = (m: Model) => m.byStatus("held").length > 0;
  protected edges = () => EDGES_CONFIRM;
  protected async exec(m: Model, r: Real) {
    return confirmChecked(m, r, pick(m.byStatus("held"), this.idx));
  }
}

class MoveCmd extends Cmd {
  constructor(readonly idx: number, readonly staff: Key, readonly day: number, readonly half: number, readonly stale: boolean, faults: readonly Fault[] = []) {
    super(faults);
  }
  protected label = () => `move(#${this.idx} -> ${this.staff} d${this.day}.${this.half}${this.stale ? ", stale" : ""})`;
  protected allowed = (m: Model) => {
    const list = m.byStatus("held", "confirmed");
    if (list.length === 0) return false;
    const v = pick(list, this.idx);
    return !(v.staff === this.staff && v.startMs === slotMs(this.day, this.half));
  };
  protected async exec(m: Model, r: Real) {
    const mv = pick(m.byStatus("held", "confirmed"), this.idx);
    const startMs = slotMs(this.day, this.half);
    const free = m.free(this.staff, startMs, mv.id);
    const res = await moveVisit(r.userDeps, {
      tenantId: w.tenantId,
      id: mv.id,
      startsAt: iso(startMs),
      staffId: r.staff[this.staff],
      expectedStartsAt: this.stale ? iso(mv.startMs + 5 * 60_000) : iso(mv.startMs),
      expectedStaffId: r.staff[mv.staff],
    });
    const snap = await r.snapshot();
    const db = snap.visits.find((v) => v.id === mv.id);
    const out: string[] = [];
    if (!db) return ["the visit is gone"];
    const moved = db.staff_id === r.staff[this.staff] && ms(db.starts_at) === startMs;
    const expectOk = free && !this.stale;
    if (res.ok !== moved) out.push(`R11: the move ${moved ? "happened" : "did not happen"} in the database but the answer is ${res.ok ? "ok" : res.code}`);
    if (res.ok !== expectOk) out.push(`the move to a ${free ? "free" : "taken"} slot${this.stale ? " with a stale expectation" : ""} answered ${res.ok ? "ok" : res.code}`);
    // A stale expectation is `changed`; when the slot is taken too, either refusal may come first.
    const refusals = this.stale ? (free ? ["changed"] : ["changed", "slot_taken"]) : ["slot_taken"];
    if (!res.ok && !expectOk && !refusals.includes(res.code)) out.push(`the refused move answered ${res.code}, expected ${refusals.join(" or ")}`);
    if (res.ok) out.push(...compareAnswer(res, snap, mv.id));
    if (moved) {
      mv.staff = this.staff;
      mv.startMs = startMs;
      mv.endMs = startMs + HOUR;
      if (!m.connected[this.staff]) m.nullOk.add(mv.id);
    }
    return out;
  }
}

class CancelCmd extends Cmd {
  constructor(readonly idx: number, faults: readonly Fault[] = []) {
    super(faults);
  }
  protected label = () => `cancel(#${this.idx})`;
  protected allowed = (m: Model) => m.visits.some(m.live);
  protected edges = () => EDGES_CANCEL;
  protected async exec(m: Model, r: Real) {
    const mv = pick(m.visits.filter(m.live), this.idx);
    const res = await cancelVisit(r.userDeps, w.tenantId, mv.id, "model");
    mv.status = "cancelled";
    const snap = await r.snapshot();
    const db = snap.visits.find((v) => v.id === mv.id);
    const out: string[] = [];
    if (db?.status !== "cancelled") out.push(`INV-5: cancel left the visit ${db?.status}`);
    if (!res.ok) out.push(`INV-5: cancel of a live visit answered ${res.code}${res.status ? ` (${res.status})` : ""}; a cancel of a live visit never answers busy or failed (R12)`);
    else out.push(...compareAnswer(res, snap, mv.id));
    return out;
  }
}

class ResolveCmd extends Cmd {
  constructor(readonly idx: number, readonly choice: "keep" | "cancel", faults: readonly Fault[] = []) {
    super(faults);
  }
  protected label = () => `${this.choice === "keep" ? "keep" : "resolveCancel"}(#${this.idx})`;
  protected allowed = (m: Model) => m.byStatus("reconciliation_required").length > 0;
  protected edges = () => EDGES_RESOLVE;
  protected async exec(m: Model, r: Real) {
    const mv = pick(m.byStatus("reconciliation_required"), this.idx);
    const pre = await r.snapshot();
    const cur = pre.rows.find((x) => x.id === pre.visits.find((v) => v.id === mv.id)?.current_event);
    const res = await resolveVisit(r.userDeps, w.tenantId, mv.id, this.choice);
    if (this.choice === "cancel") mv.status = "cancelled";
    else if (res.ok) mv.status = "confirmed";
    const snap = await r.snapshot();
    const db = snap.visits.find((v) => v.id === mv.id);
    const out: string[] = [];
    if (this.choice === "cancel") {
      if (db?.status !== "cancelled") out.push(`INV-5: resolve-cancel left the visit ${db?.status}`);
      if (!res.ok) out.push(`INV-5: resolve-cancel answered ${res.code}`);
      return out;
    }
    if (!res.ok) {
      out.push(`keep of a reconciliation_required visit answered ${res.code}`);
      return out;
    }
    if (db?.status !== "confirmed") out.push(`keep left the visit ${db?.status}`);
    // R4: current gone/never_sent -> a new row is opened; current null or released -> stays null.
    const now = snap.rows.find((x) => x.id === db?.current_event);
    if (cur && cur.state === "gone" && cur.gone_reason === "never_sent" && !now) out.push("R4: keep from a gone/never_sent current row left no current row (F2): nobody is asked and nothing will be written");
    if (!cur || cur.state === "released") m.nullOk.add(mv.id);
    if (!snap.conns.some((c) => c.staff_id === db?.staff_id && c.status === "connected")) m.nullOk.add(mv.id);
    return out;
  }
}

class ReleaseCmd extends Cmd {
  constructor(readonly idx: number, faults: readonly Fault[] = []) {
    super(faults);
  }
  protected label = () => `release(#${this.idx})`;
  protected allowed = (m: Model) => m.visits.length > 0;
  protected async exec(m: Model, r: Real) {
    const before = await r.snapshot();
    const plan = r.releasePlan(before);
    if (plan.length === 0) return [];
    const { row, verdict } = pick(plan, this.idx);
    // R5 and R9: releasing a visit's current row sets current_event to null, and a null current row is then allowed.
    const wasCurrent = before.visits.find((v) => v.id === row.appointment_id)?.current_event === row.id;
    const released = () => {
      r.arm(row);
      if (wasCurrent) m.nullOk.add(row.appointment_id);
    };
    const res = await releaseEvent(r.userDeps, w.tenantId, row.id);
    const out: string[] = [];
    if (verdict.ok) {
      if (!res.ok) out.push(`INV-11/R5: a release the spec allows (${verdict.why}) answered ${res.code}`);
      else released();
      return out;
    }
    if (verdict.why.startsWith("R6")) {
      // R6: while a write may still land the answer is `busy`; a release repeated when its window has passed succeeds (R13, L5).
      if (res.ok) {
        out.push(`R6/INV-10: a release of row ${row.seq} was accepted while a write may still land (${verdict.why})`);
        released();
        return out;
      }
      if (res.code !== "busy") out.push(`R6: a release while a write may land answered ${res.code}, not busy`);
      const wait = Math.max(0, (ms(row.check_after) ?? 0) - Date.now(), row.step_until ? Math.max(0, (ms(row.step_until) ?? 0) + SETTLE - Date.now()) : 0);
      if (!row.step_op || row.step_until) {
        await r.tick(wait + 2_000);
        m.shift(wait + 2_000);
        const again = await releaseEvent(r.userDeps, w.tenantId, row.id);
        if (!again.ok) out.push(`R13/L5: a release repeated after its window answered ${again.code}`);
        else released();
      }
      return out;
    }
    if (res.ok) out.push(`a release the spec refuses (${verdict.why}) was accepted`);
    return out;
  }
}

class FinishCmd extends Cmd {
  constructor(readonly idx: number, readonly outcome: "completed" | "no_show") {
    super();
  }
  protected label = () => `finish(#${this.idx}, ${this.outcome})`;
  protected edges = () => EDGES_FINISH;
  protected allowed = (m: Model) => m.byStatus("confirmed").some((v) => Math.abs(v.startMs - Date.now()) > GUARD);
  protected async exec(m: Model, r: Real) {
    const mv = pick(
      m.byStatus("confirmed").filter((v) => Math.abs(v.startMs - Date.now()) > GUARD),
      this.idx,
    );
    const started = mv.startMs < Date.now();
    const res = await finishVisit(r.userDeps, w.tenantId, mv.id, this.outcome);
    if (started) {
      if (!res.ok || res.status !== this.outcome) return [`finish of a started visit answered ${res.ok ? res.status : res.code}`];
      mv.finishedMs = Date.now();
      mv.status = this.outcome;
      return [];
    }
    return !res.ok && res.code === "too_early" ? [] : [`finish of a visit that has not started answered ${res.ok ? "ok" : res.code}, expected too_early`];
  }
}

class UndoFinishCmd extends Cmd {
  constructor(readonly idx: number) {
    super();
  }
  protected label = () => `undoFinish(#${this.idx})`;
  protected edges = () => EDGES_FINISH;
  protected allowed = (m: Model) => m.byStatus("completed", "no_show").some((v) => v.finishedMs !== null && Date.now() - v.finishedMs < 23 * HOUR);
  protected async exec(m: Model, r: Real) {
    const mv = pick(
      m.byStatus("completed", "no_show").filter((v) => v.finishedMs !== null && Date.now() - v.finishedMs < 23 * HOUR),
      this.idx,
    );
    const free = m.free(mv.staff, mv.startMs, mv.id);
    const res = await finishVisit(r.userDeps, w.tenantId, mv.id, "confirmed");
    if (free) {
      if (res.ok) mv.status = "confirmed";
      return res.ok && res.status === "confirmed" ? [] : [`undo of a finish with a free slot answered ${res.ok ? res.status : res.code}`];
    }
    return !res.ok && res.code === "slot_taken" ? [] : [`undo of a finish onto a taken slot answered ${res.ok ? "ok" : res.code}`];
  }
}

class JobPassCmd extends Cmd {
  constructor(readonly holdClaim: boolean, readonly idx: number, faults: readonly Fault[] = []) {
    super(faults);
  }
  protected label = () => (this.holdClaim ? `jobPass(claim #${this.idx})` : "jobPass");
  protected edges = () => EDGES_JOB;
  protected allowed = (m: Model) => !this.holdClaim || m.visits.some(m.live);
  protected async exec(m: Model, r: Real) {
    m.openAllStatus();
    const out: string[] = [];
    let token: string | null = null;
    let target: MVisit | undefined;
    let pre: Snap | undefined;
    if (this.holdClaim) {
      target = pick(m.visits.filter(m.live), this.idx);
      token = await claimVisit(r.serviceClient, w.tenantId, target.id);
      pre = await r.snapshot();
    }
    const res = await r.env.job({ maxRows: 100 });
    if (res.errors > 0) out.push(`the job reported ${res.errors} error(s)`);
    if (res.skipped) out.push("the job's lease was held by someone else");
    if (token && target && pre) {
      const post = await r.snapshot();
      for (const row of pre.rows.filter((x) => x.appointment_id === target!.id)) {
        const now = post.rows.find((x) => x.id === row.id);
        if (now && (now.step_op !== row.step_op || (now.check_after ?? null) !== (row.check_after ?? null))) out.push(`R6: under a live claim the job changed step_op or check_after of row ${row.seq}`);
      }
      await releaseVisit(r.serviceClient, w.tenantId, target.id, token);
    }
    return out;
  }
}

type TickKind = "short" | "settle" | "dead" | "day";
const TICKS: Record<TickKind, number> = { short: 20_000, settle: 130_000, dead: 31 * 60_000, day: 4 * DAY_MS };
class TickCmd extends Cmd {
  constructor(readonly kind: TickKind, readonly secondsOverride?: number) {
    super();
  }
  protected label = () => `tick(${this.secondsOverride ?? TICKS[this.kind] / 1000} s)`;
  /** A day-long tick would expire holds and carry settling visits past their start: only when everything is settled. */
  protected allowed = (m: Model) => this.kind !== "day" || m.byStatus("held", "pending_external", "reconciliation_required").length === 0;
  protected edges = () => EDGES_JOB;
  protected async exec(m: Model, r: Real) {
    m.openAllStatus();
    const by = this.secondsOverride ? this.secondsOverride * 1000 : TICKS[this.kind];
    await r.tick(by);
    m.shift(by);
    return [];
  }
}

class LandCmd extends Cmd {
  protected label = () => "landOne";
  protected allowed = () => true;
  protected async exec(_m: Model, r: Real) {
    r.fake.landFirst();
    return [];
  }
}

type ConnOp = "down" | "up" | "disconnect" | "reconnect_same" | "reconnect_other";
class ConnCmd extends Cmd {
  constructor(readonly op: ConnOp, readonly key: Key) {
    super();
  }
  protected label = () => `connection(${this.key}, ${this.op})`;
  protected allowed = (m: Model) => (this.op.startsWith("reconnect") ? true : m.connected[this.key]);
  protected async exec(m: Model, r: Real) {
    const staffId = r.staff[this.key];
    const conn = r.env.connIds.get(staffId);
    if (this.op === "down" || this.op === "up") {
      if (conn) r.env.fr.setUnavailable(conn, this.op === "down");
    } else if (this.op === "disconnect") {
      await r.env.disconnect(staffId);
      m.connected[this.key] = false;
    } else {
      const calendar = this.op === "reconnect_same" ? r.env.calendarOfStaff.get(staffId) : `cal2-${staffId}`;
      r.connections.add(await r.env.connect(staffId, calendar));
      m.connected[this.key] = true;
    }
    return [];
  }
}

class PersonEditCmd extends Cmd {
  constructor(readonly idx: number, readonly how: "delete" | "move") {
    super();
  }
  protected label = () => `personEdit(#${this.idx}, ${this.how})`;
  protected allowed = (m: Model) => m.byStatus("confirmed").length > 0;
  protected async exec(m: Model, r: Real) {
    const mv = pick(m.byStatus("confirmed"), this.idx);
    const row = r.personEdit(await r.snapshot(), mv.id, this.how);
    if (row) m.edited.add(row.id);
    return [];
  }
}

type RaceKind = "confirm_job" | "move_job" | "cancel_job" | "sync_job" | "hold_hold" | "confirm_hold";
class RaceCmd extends Cmd {
  constructor(readonly kind: RaceKind, readonly idx: number, readonly staff: Key, readonly day: number, readonly half: number) {
    super();
  }
  protected label = () => `race(${this.kind}, #${this.idx})`;
  protected edges = (): Edges => (this.kind === "hold_hold" ? EDGES_NONE : this.kind === "confirm_hold" ? EDGES_CONFIRM : mergeEdges(EDGES_JOB, EDGES_CONFIRM, EDGES_CANCEL));
  protected allowed = (m: Model) => {
    if (this.kind === "hold_hold") return true;
    if (this.kind === "confirm_job" || this.kind === "confirm_hold") return m.byStatus("held").length > 0;
    if (this.kind === "move_job") return m.byStatus("held", "confirmed").length > 0;
    return m.visits.some(m.live);
  };
  protected async exec(m: Model, r: Real) {
    r.strictBegin = false; // another writer moves the rows between the read and the call
    if (this.kind === "confirm_hold") m.openStatus(pick(m.byStatus("held"), this.idx).id);
    else if (this.kind !== "hold_hold") m.openAllStatus();
    const out: string[] = [];
    const job = () => r.env.job({ maxRows: 100 });
    const hold = (staff: Key, startMs: number) =>
      holdVisit(r.userDeps, { tenantId: w.tenantId, staffId: r.staff[staff], appointmentTypeId: w.typeId, startsAt: iso(startMs), holdMinutes: 1440, idempotencyKey: newKey() });
    switch (this.kind) {
      case "hold_hold": {
        const startMs = slotMs(this.day, this.half);
        const free = m.free(this.staff, startMs);
        const [a, b] = await Promise.all([hold(this.staff, startMs), hold(this.staff, startMs)]);
        const winners = [a, b].filter((x) => x.ok);
        if (winners.length !== (free ? 1 : 0)) out.push(`two holds of one slot: ${winners.length} won, expected ${free ? 1 : 0}`);
        for (const x of [a, b]) if (!x.ok && x.code !== "slot_taken") out.push(`the losing hold answered ${x.code}, expected slot_taken`);
        for (const x of winners) if (x.ok) m.visits.push({ id: x.id, staff: this.staff, startMs, endMs: startMs + HOUR, status: "held", finishedMs: null });
        break;
      }
      case "confirm_hold": {
        // P19: the confirm of a held visit and a new hold of the same slot by another call, at the same time.
        const mv = pick(m.byStatus("held"), this.idx);
        const [c, h] = await Promise.all([confirmVisit(r.userDeps, w.tenantId, mv.id), hold(mv.staff, mv.startMs)]);
        if (h.ok) out.push("a hold of a slot held by a visit that is being confirmed succeeded");
        else if (h.code !== "slot_taken") out.push(`the competing hold answered ${h.code}, expected slot_taken`);
        if (!c.ok && c.code === "busy") out.push("the confirm answered busy while only a hold competed");
        break;
      }
      case "confirm_job": {
        const mv = pick(m.byStatus("held"), this.idx);
        await Promise.all([confirmVisit(r.userDeps, w.tenantId, mv.id), job()]);
        if (!m.connected[mv.staff]) m.nullOk.add(mv.id);
        break;
      }
      case "move_job": {
        const mv = pick(m.byStatus("held", "confirmed"), this.idx);
        const startMs = slotMs(this.day, this.half);
        if (m.free(this.staff, startMs, mv.id) && !(mv.staff === this.staff && mv.startMs === startMs)) {
          const [res] = await Promise.all([moveVisit(r.userDeps, { tenantId: w.tenantId, id: mv.id, startsAt: iso(startMs), staffId: r.staff[this.staff], expectedStartsAt: iso(mv.startMs) }), job()]);
          const db = (await r.snapshot()).visits.find((v) => v.id === mv.id);
          if (db && db.staff_id === r.staff[this.staff] && ms(db.starts_at) === startMs) {
            mv.staff = this.staff;
            mv.startMs = startMs;
            mv.endMs = startMs + HOUR;
            if (!m.connected[this.staff]) m.nullOk.add(mv.id);
          } else if (res.ok) out.push("a move answered ok but the database did not move");
        }
        break;
      }
      case "cancel_job": {
        const mv = pick(m.visits.filter(m.live), this.idx);
        const [res] = await Promise.all([cancelVisit(r.userDeps, w.tenantId, mv.id, "race"), job()]);
        if (!res.ok) out.push(`INV-5: cancel racing the job answered ${res.code}`);
        break;
      }
      case "sync_job": {
        const mv = pick(m.visits.filter(m.live), this.idx);
        await Promise.all([syncVisit(r.userDeps, w.tenantId, mv.id), job()]);
        break;
      }
    }
    return out;
  }
}

/** The drain (spec section 1) and the after-drain rules. Always the last command; not shrunk away. */
class DrainCmd implements fc.AsyncCommand<Model, Real, false> {
  toString = () => "drain";
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    m.history.push("drain");
    await r.beginStep();
    const problems = await r.drain({ editedRows: m.edited, nullOk: m.nullOk });
    m.shift(r.shiftMs); // the drain moved every clock of the run back; the model's times move with them
    m.newStep();
    m.openAllStatus();
    const { after, violations } = await r.endStep(m.expected(r), EDGES_JOB);
    m.reconcile(after);
    const all = [...problems, ...violations];
    if (all.length > 0) throw new Error(`the drain broke the spec:\n  ${all.join("\n  ")}\nhistory: ${m.history.join(" -> ")}`);
  }
}

// ------------------------------------------------------------------------------------------------ running

async function runCommands(cmds: Iterable<fc.AsyncCommand<Model, Real, false>>): Promise<void> {
  const real = await Real.create(w);
  const model = new Model();
  try {
    await fc.asyncModelRun(() => ({ model, real }), [...cmds, new DrainCmd()]);
  } finally {
    await real.dispose();
  }
}

const D = 2;

describe("named histories: each must fail on the engine of fix/s2 (39c5146) and pass on the fixed one", () => {
  const T = 200_000;

  it("F1: book with a create that timed out and lands late and a record that never arrives; the job must not conclude 'absent' (INV-8, INV-1)", async () => {
    await runCommands([new BookCmd("a", D, 0, [fake("create", "late_timeout"), DROP]), new JobPassCmd(false, 0), new TickCmd("settle", 150)]);
  }, T);

  it("the create that answers 5xx and lands late: the lookup must not conclude 'absent' (INV-8, INV-1)", async () => {
    await runCommands([new BookCmd("a", D, 0, [fake("create", "late_5xx")]), new JobPassCmd(false, 0), new TickCmd("settle", 150)]);
  }, T);

  it("INV-4 (a): move with a patch that lands late and a record that never arrives, then Undo, then the late patch lands", async () => {
    await runCommands([
      new BookCmd("a", D, 0),
      new MoveCmd(0, "a", D, 1, false, [fake("patch", "late_timeout"), DROP]),
      new MoveCmd(0, "a", D, 0, false),
      new TickCmd("settle", 150),
    ]);
  }, T);

  it("INV-4 (b): move with a patch that answers 5xx and lands late (the lookup shows the old times), the next loop patches, Undo, the late patch lands", async () => {
    await runCommands([
      new BookCmd("a", D, 0),
      new MoveCmd(0, "a", D, 1, false, [fake("patch", "late_5xx")]),
      new MoveCmd(0, "a", D, 0, false),
      new TickCmd("settle", 150),
    ]);
  }, T);

  it("INV-4 (c): the first history with the Undo's answer lost (R11 says moved; nothing re-reads a converged row)", async () => {
    await runCommands([
      new BookCmd("a", D, 0),
      new MoveCmd(0, "a", D, 1, false, [fake("patch", "late_timeout"), DROP]),
      new MoveCmd(0, "a", D, 0, false, [lost("appointment_move")]),
      new TickCmd("settle", 150),
    ]);
  }, T);

  it("a late patch that is overtaken by a later move must not leave the calendar at the old times (present_late, R2)", async () => {
    await runCommands([
      new BookCmd("a", D, 0),
      new MoveCmd(0, "a", D, 1, false, [fake("patch", "late_5xx")]),
      new MoveCmd(0, "a", D, 2, false),
      new TickCmd("settle", 150),
    ]);
  }, T);

  it("present_late: a person moves the event to the sent times before the lookup of a 5xx patch; a later move's patch must not be overtaken (R2, R1)", async () => {
    await runCommands([
      new BookCmd("a", D, 0),
      new MoveCmd(0, "a", D, 1, false, [fake("patch", "late_5xx"), { t: "sentOnGet", startMs: slotMs(D, 1) }]),
      new MoveCmd(0, "a", D, 2, false),
      new TickCmd("settle", 150),
    ]);
  }, T);

  it("F3: the create is refused for access (429); the job's lookup must not turn 'nothing was sent' into a failed visit (R3, INV-9)", async () => {
    await runCommands([new BookCmd("a", D, 0, [fake("create", "rate_limited")]), new JobPassCmd(false, 0)]);
  }, T);

  it("F2: Alice's calendar is down for good; book, 31 minutes, three job runs, Keep: the visit must not end with nothing and nobody asked (R4, R5, INV-11, L3, Q7)", async () => {
    await runCommands([
      new ConnCmd("down", "a"),
      new BookCmd("a", D, 0),
      new TickCmd("dead", 31 * 60),
      new JobPassCmd(false, 0),
      new JobPassCmd(false, 0),
      new JobPassCmd(false, 0),
      new ResolveCmd(0, "keep"),
    ]);
  }, T);

  it("F2 (INV-11): move to Bob with the create refused; the visit reads needs_person and one release must succeed (R5)", async () => {
    await runCommands([new BookCmd("a", D, 0), new MoveCmd(0, "b", D, 0, false, [fake("create", "failed")]), new ReleaseCmd(0)]);
  }, T);

  it("INV-10 (original): a left-behind row needs a person (delete refused); the job's next delete times out late; release; the delete lands", async () => {
    await runCommands([
      new BookCmd("a", D, 0),
      new MoveCmd(0, "b", D, 0, false, [fake("delete", "forbidden")]),
      new JobPassCmd(false, 0, [fake("delete", "late_timeout")]),
      new ReleaseCmd(0),
      new TickCmd("settle", 150),
    ]);
  }, T);

  it("INV-10 (revised): left-behind row needs a person; the delete answers 5xx and lands late; the lookup times out; release; the delete lands", async () => {
    await runCommands([
      new BookCmd("a", D, 0),
      new MoveCmd(0, "b", D, 0, false, [fake("delete", "forbidden")]),
      new JobPassCmd(false, 0, [fake("delete", "late_5xx"), fake("get", "timeout_never")]),
      new ReleaseCmd(0),
      new TickCmd("settle", 150),
    ]);
  }, T);

  it("R7: a completed visit whose replacement create never landed must not read 'syncing' for ever (L3)", async () => {
    await runCommands([
      new BookCmd("a", D, 0),
      new MoveCmd(0, "b", D, 0, false, [fake("create", "timeout_never")]),
      new TickCmd("day"),
      new FinishCmd(0, "completed"),
      new TickCmd("settle", 150),
      new JobPassCmd(false, 0),
    ]);
  }, T);

  it("a clean run: book, move, cancel on both calendars and the drain all hold on any engine", async () => {
    await runCommands([new BookCmd("a", D, 0), new BookCmd("b", D, 1), new BookCmd("c", D, 0), new MoveCmd(0, "a", D, 2, false), new CancelCmd(1), new JobPassCmd(false, 0)]);
  }, T);
});

describe("controls: histories the spec allows, which must pass on any engine", () => {
  it("a release of the current row of a visit that needs a person leaves a null current row, and the drain accepts it (R5, R9)", async () => {
    // The step B review's probe: the release is allowed, and R9 lets a person's release leave current_event null.
    await runCommands([new BookCmd("a", D, 0), new MoveCmd(0, "a", D, 1, false, [fake("patch", "failed")]), new ReleaseCmd(0)]);
  }, 200_000);
});

describe("R2 and R13: `present_late` (patch only, with the sent times) and begin's window", () => {
  const T = 90_000;
  type Answer = { error?: string; action?: string; status?: string };

  /** A confirmed visit on a calendar, moved in the database only, claimed and begun: the engine would now send a patch. */
  async function begunPatch() {
    const env = w.makeEnv({ budgetMs: 120 });
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    const row = await w.current(id);
    const to = w.slot(17);
    const moved = await w.owner.client.rpc("appointment_move", { p_tenant_id: w.tenantId, p_id: id, p_starts_at: to, p_staff_id: null, p_expected_starts_at: null, p_expected_staff_id: null });
    expect(moved.error).toBeNull();
    const token = (await claimVisit(db, w.tenantId, id))!;
    expect(token).toBeTruthy();
    const begin = async () => ((await db.rpc("calendar_event_begin_service", { p_tenant_id: w.tenantId, p_row_id: row.id, p_token: token })).data ?? {}) as Answer;
    const record = (answer: string, seen: { from: string | null; to: string | null }, op = "patch") =>
      db.rpc("calendar_event_record_service", {
        p_tenant_id: w.tenantId,
        p_row_id: row.id,
        p_token: token,
        p_op: op,
        p_answer: answer,
        p_seen_starts_at: seen.from,
        p_seen_ends_at: seen.to,
        p_refused_reason: null,
      });
    const release = () => releaseVisit(db, w.tenantId, id, token);
    return { id, row, to, begin, record, release };
  }

  it("record refuses present_late for a patch without the seen times (R2)", async () => {
    const x = await begunPatch();
    try {
      expect((await x.begin()).action).toBe("patch");
      const res = await x.record("present_late", { from: null, to: null });
      const refused = res.error !== null || typeof (res.data as Answer | null)?.error === "string";
      expect(refused).toBe(true);
      expect((await w.current(x.id)).step_op).toBe("patch"); // nothing was consumed
    } finally {
      await x.release();
    }
  }, T);

  it("record refuses present_late for a create (R2: a create's lookup may conclude only `present`)", async () => {
    // Passes today for the wrong reason (the answer is unknown to the old engine); it pins the rule for the fixed one.
    const env = w.makeEnv({ budgetMs: 120 });
    const staff = await env.newStaff(true);
    const v = await hold(w, env, staff, w.slot(15));
    expect((await w.owner.client.rpc("appointment_confirm", { p_tenant_id: w.tenantId, p_id: v.id })).data).toMatchObject({ needs_external: true });
    const token = (await claimVisit(db, w.tenantId, v.id))!;
    try {
      const begun = (await db.rpc("appointment_begin_external_service", { p_tenant_id: w.tenantId, p_id: v.id, p_token: token })).data as { external?: { row_id?: string } };
      const rowId = begun.external!.row_id!;
      const b = ((await db.rpc("calendar_event_begin_service", { p_tenant_id: w.tenantId, p_row_id: rowId, p_token: token })).data ?? {}) as Answer & { starts_at?: string; ends_at?: string };
      expect(b.action).toBe("create");
      const res = await db.rpc("calendar_event_record_service", {
        p_tenant_id: w.tenantId,
        p_row_id: rowId,
        p_token: token,
        p_op: "create",
        p_answer: "present_late",
        p_seen_starts_at: b.starts_at ?? null,
        p_seen_ends_at: b.ends_at ?? null,
        p_refused_reason: null,
      });
      expect(res.error !== null || typeof (res.data as Answer | null)?.error === "string").toBe(true);
      expect((await w.ledger(v.id))[0]!.state).toBe("unknown");
    } finally {
      await releaseVisit(db, w.tenantId, v.id, token);
    }
  }, T);

  it("present_late for a patch with the sent times is accepted, leaves the row `exists` with a window, and begin then waits (R2, R1)", async () => {
    // Fails today: the record function knows no `present_late` (it answers `invalid`).
    const x = await begunPatch();
    try {
      expect((await x.begin()).action).toBe("patch");
      const visit = (await w.row(x.id)) as { starts_at: string; ends_at: string };
      const res = await x.record("present_late", { from: new Date(visit.starts_at).toISOString(), to: new Date(visit.ends_at).toISOString() });
      expect(res.error).toBeNull();
      expect((res.data as Answer | null)?.error).toBeUndefined();
      const row = await w.current(x.id);
      expect(row.state).toBe("exists");
      expect(new Date(String(row.seen_starts_at)).toISOString()).toBe(new Date(visit.starts_at).toISOString());
      expect(Date.parse(String(row.check_after))).toBeGreaterThan(Date.now());
      expect((await x.begin()).action).toBe("wait"); // no further write until the window passes
      const released = await releaseEvent({ user: w.owner.client }, w.tenantId, x.row.id);
      expect(!released.ok && released.code).toBe("busy"); // R6: the window is open, the release waits
    } finally {
      await x.release();
    }
  }, T);
});

// ------------------------------------------------------------------------------------------------ the random run

const slotArb = { day: fc.constantFrom(2, 3), half: fc.constantFrom(0, 1, 2) };
const keyArb = fc.constantFrom<Key>(...KEYS);
const calKeyArb = fc.constantFrom<Key>(...CALENDAR_KEYS);
const idxArb = fc.nat(5);

const commandArbs: Array<fc.Arbitrary<fc.AsyncCommand<Model, Real, false>>> = [
  ...Array.from({ length: 2 }, () => fc.record({ s: keyArb, ...slotArb }).map((x) => new HoldCmd(x.s, x.day, x.half))),
  ...Array.from({ length: 3 }, () => fc.record({ s: keyArb, ...slotArb, f: faultArb(WRITE_FAULTS) }).map((x) => new BookCmd(x.s, x.day, x.half, x.f))),
  fc.record({ i: idxArb, f: faultArb(WRITE_FAULTS) }).map((x) => new ConfirmCmd(x.i, x.f)),
  ...Array.from({ length: 3 }, () => fc.record({ i: idxArb, s: keyArb, ...slotArb, stale: fc.boolean(), f: faultArb(MOVE_FAULTS) }).map((x) => new MoveCmd(x.i, x.s, x.day, x.half, x.stale && x.i % 3 === 0, x.f))),
  fc.record({ i: idxArb, f: faultArb(CANCEL_FAULTS) }).map((x) => new CancelCmd(x.i, x.f)),
  fc.record({ i: idxArb, c: fc.constantFrom<"keep" | "cancel">("keep", "cancel") }).map((x) => new ResolveCmd(x.i, x.c)),
  fc.record({ i: idxArb }).map((x) => new ReleaseCmd(x.i)),
  fc.record({ i: idxArb, o: fc.constantFrom<"completed" | "no_show">("completed", "no_show") }).map((x) => new FinishCmd(x.i, x.o)),
  fc.record({ i: idxArb }).map((x) => new UndoFinishCmd(x.i)),
  ...Array.from({ length: 3 }, () => fc.record({ c: fc.boolean(), i: idxArb, f: faultArb(JOB_FAULTS) }).map((x) => new JobPassCmd(x.c && x.i % 2 === 0, x.i, x.f))),
  ...Array.from({ length: 2 }, () => fc.constantFrom<TickKind>("short", "settle", "settle", "dead", "day").map((k) => new TickCmd(k))),
  fc.constant(new LandCmd()),
  fc.record({ o: fc.constantFrom<ConnOp>("down", "up", "disconnect", "reconnect_same", "reconnect_other"), k: calKeyArb }).map((x) => new ConnCmd(x.o, x.k)),
  fc.record({ i: idxArb, h: fc.constantFrom<"delete" | "move">("delete", "move") }).map((x) => new PersonEditCmd(x.i, x.h)),
  fc.record({ k: fc.constantFrom<RaceKind>("confirm_job", "move_job", "cancel_job", "sync_job", "hold_hold", "confirm_hold"), i: idxArb, s: keyArb, ...slotArb }).map((x) => new RaceCmd(x.k, x.i, x.s, x.day, x.half)),
];

describe("random model run (fc.commands)", () => {
  it(`smoke check (new seed each run; the named histories carry the proof): runs ${RUNS} sequences of up to 10 commands inside ${Math.round(BUDGET_MS / 1000)} s; seed ${SEED}`, async () => {
    const started = Date.now();
    let failedAt = 0;
    let runs = 0;
    let lastFailure = ""; // the last failing run is the smallest one that shrinking accepted
    const property = fc.asyncProperty(fc.commands(commandArbs, { maxCommands: 10, ...(REPLAY ? { replayPath: REPLAY } : {}) }), async (cmds) => {
      const now = Date.now();
      // Out of time: pass quickly, so the run (and any shrinking) ends. A failure earns its shrinking some extra time.
      if (failedAt === 0 && now - started > BUDGET_MS) return;
      if (failedAt !== 0 && now - failedAt > SHRINK_MS) return;
      runs += 1;
      try {
        await runCommands(cmds);
      } catch (error) {
        if (failedAt === 0) failedAt = Date.now();
        lastFailure = error instanceof Error ? error.message : String(error);
        throw error;
      }
    });
    try {
      await fc.assert(property, { numRuns: RUNS, seed: SEED, ...(PATH ? { path: PATH } : {}), endOnFailure: false, verbose: 1 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const path = /path: "([^"]+)"/.exec(message)?.[1] ?? PATH;
      const replay = /replayPath="([^"]+)"/.exec(message)?.[1] ?? REPLAY;
      throw new Error(
        `${message}\n\nThe last (shrunk) failure:\n${lastFailure}\n\nReplay the whole search: MODEL_SEED=${SEED} MODEL_RUNS=${RUNS}\nReplay the shrunk case: MODEL_SEED=${SEED} MODEL_RUNS=${RUNS}${path ? ` MODEL_PATH=${path}` : ""}${replay ? ` MODEL_REPLAY=${replay}` : ""}`,
      );
    }
    expect(runs).toBeGreaterThan(0);
  }, BUDGET_MS + SHRINK_MS + 60_000);
});
