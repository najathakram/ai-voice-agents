import type { FakeCalendar, StoredEvent } from "./fake-calendar";

/**
 * The safety rules and liveness checks of the S2 scheduling spec (S2-spec.md, sections 4 and 5) as PURE functions over
 * a snapshot of the database and the fake calendar. The model test (tests/integration/scheduling-model.test.ts) takes a
 * snapshot before and after every command and calls these; tests/unit/scheduling-model-invariants.test.ts feeds them
 * hand-built snapshots to prove they flag the named histories (F1, F2, F3, the INV-4 and INV-10 sequences) and accept
 * a correct state. Nothing here touches a database or the network.
 *
 * Every function returns a list of violations (empty = the rule holds). A violation text starts with the rule's id.
 */

export type Status = "held" | "pending_external" | "confirmed" | "reconciliation_required" | "failed" | "expired" | "cancelled" | "completed" | "no_show";

export const SETTLE_MS = 120_000;
/** A claim lasts 60 s (book.ts CLAIM_SECONDS); 10 s of slack for clocks and the query itself. */
export const CLAIM_MS = 60_000;
export const WRITE_OPS = ["create", "patch", "delete"] as const;

export interface VisitRow {
  id: string;
  staff_id: string;
  status: Status;
  starts_at: string;
  ends_at: string;
  hold_expires_at: string | null;
  finished_at: string | null;
  current_event: string | null;
}

export interface RowX {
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
  /** Present once the migration has them (R1, R13); undefined on today's engine. */
  step_until?: string | null;
  release_refused_at?: string | null;
}

export interface ConnRow {
  id: string;
  staff_id: string;
  status: string;
  unavailable_since: string | null;
  unavailable_count: number;
}

export interface Snap {
  visits: VisitRow[];
  rows: RowX[];
  conns: ConnRow[];
  /** One entry per held claim (today `appointments.settle_until`, after R8 `appointment_claims.until`). */
  claims: Array<{ appointmentId: string; untilMs: number }>;
  /** What `appointment_state_service` says each visit's outside calendar is: none, syncing, synced, needs_person. */
  calendar: Map<string, string>;
  /** The test machine's clock when the snapshot was read. */
  nowMs: number;
}

/** What the invariants need from the fake calendar (the real FakeCalendar satisfies it). */
export type FakeLike = Pick<FakeCalendar, "eventsWithPrefix" | "event" | "pending" | "calls" | "callSeq" | "landed">;

export const ms = (v: string | null | undefined): number | null => {
  if (!v) return null;
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : null;
};
export const short = (id: string) => id.slice(0, 8);
export const hexOf = (id: string) => id.replaceAll("-", "");
export const rowKey = (r: Pick<RowX, "calendar_id" | "event_id">) => `${r.calendar_id}|${r.event_id}`;
export const isLive = (r: RowX) => r.state === "unknown" || r.state === "exists";
export const hasWriteStep = (r: RowX) => (WRITE_OPS as readonly string[]).includes(r.step_op ?? "");
const sameInstant = (a: string | null | undefined, b: string | null | undefined) => {
  const x = ms(a);
  const y = ms(b);
  return x !== null && y !== null && x === y;
};

/** wanted (M:497): the current row of a visit that still wants an event. */
const WANTED_STATUSES: readonly Status[] = ["pending_external", "confirmed", "reconciliation_required", "completed", "no_show"];
export const isWanted = (v: VisitRow, r: RowX) => v.current_event === r.id && WANTED_STATUSES.includes(v.status);

/**
 * converged (spec section 1): no write step_op, and either wanted, exists and seen times = visit times, or not wanted and
 * not live. (Today's `calendar_event_converged` ignores step_op; the spec does not.)
 */
export function isConverged(v: VisitRow, r: RowX): boolean {
  if (hasWriteStep(r)) return false;
  if (isWanted(v, r)) return r.state === "exists" && sameInstant(r.seen_starts_at, v.starts_at) && sameInstant(r.seen_ends_at, v.ends_at);
  return !isLive(r);
}

// ------------------------------------------------------------------------------------------------ status flow

export type Edges = Partial<Record<Status, readonly Status[]>>;

/** The edges of spec section 2 that one kind of command may follow. A visit may follow zero or more of them inside one command. */
export const EDGES_NONE: Edges = {};
/** hold then confirm (or confirm alone): the answers of the provider decide between confirmed, pending, rr and failed. */
export const EDGES_CONFIRM: Edges = {
  held: ["pending_external", "confirmed", "reconciliation_required", "failed"],
  pending_external: ["confirmed", "reconciliation_required", "failed"],
};
/** the job (jobPass, tick, drain, a race that runs the job): holds expire, pending settles, rr resolves by itself. */
export const EDGES_JOB: Edges = {
  held: ["expired"],
  pending_external: ["confirmed", "reconciliation_required", "failed"],
  reconciliation_required: ["confirmed", "failed"],
};
export const EDGES_CANCEL: Edges = {
  held: ["cancelled"],
  pending_external: ["cancelled"],
  reconciliation_required: ["cancelled"],
  confirmed: ["cancelled"],
};
export const EDGES_FINISH: Edges = { confirmed: ["completed", "no_show"], completed: ["confirmed"], no_show: ["confirmed"] };
export const EDGES_RESOLVE: Edges = { reconciliation_required: ["confirmed", "cancelled"] };
export const mergeEdges = (...all: Edges[]): Edges => {
  const out: Record<string, Status[]> = {};
  for (const e of all) for (const [k, list] of Object.entries(e)) out[k] = [...new Set([...(out[k] ?? []), ...(list as Status[])])];
  return out as Edges;
};

/** Can a visit have gone from one status to the other inside one command (zero or more of the allowed edges)? */
export function reaches(from: Status, to: Status, edges: Edges): boolean {
  if (from === to) return true;
  const seen = new Set<Status>([from]);
  const todo: Status[] = [from];
  while (todo.length > 0) {
    for (const next of edges[todo.pop()!] ?? []) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        todo.push(next);
      }
    }
  }
  return false;
}

// ------------------------------------------------------------------------------------------------ after every command

/** INV-1: no event of ours is on the calendar while its row is gone (or has no row at all). */
export function checkInv1(snap: Snap, fake: FakeLike): string[] {
  const out: string[] = [];
  for (const v of snap.visits)
    for (const { calendarId, event } of fake.eventsWithPrefix(hexOf(v.id))) {
      const row = snap.rows.find((r) => r.appointment_id === v.id && r.calendar_id === calendarId && r.event_id === event.id);
      if (!row) out.push(`INV-1: event ${event.id} is on calendar ${calendarId} and has no ledger row`);
      else if (row.state === "gone") out.push(`INV-1: event ${event.id} is on calendar ${calendarId} while its row ${row.seq} of visit ${short(v.id)} is gone/${row.gone_reason}`);
    }
  return out;
}

export interface ExpectedVisit {
  id: string;
  staffId: string;
  startMs: number;
  endMs: number;
}

/** INV-3: staff and times equal the last accepted move (or the hold), shifted by ticks. */
export function checkInv3(snap: Snap, expected: readonly ExpectedVisit[]): string[] {
  const out: string[] = [];
  for (const e of expected) {
    const v = snap.visits.find((x) => x.id === e.id);
    if (!v) {
      out.push(`INV-3: visit ${short(e.id)} is missing`);
      continue;
    }
    const s = ms(v.starts_at);
    const t = ms(v.ends_at);
    if (v.staff_id !== e.staffId || s === null || t === null || Math.abs(s - e.startMs) > 1 || Math.abs(t - e.endMs) > 1)
      out.push(`INV-3: visit ${short(e.id)} is with ${short(v.staff_id)} at ${v.starts_at}, the last accepted request says ${short(e.staffId)} at ${new Date(e.startMs).toISOString()}`);
  }
  return out;
}

/** L5: a claim ends within 60 s. */
export function checkClaims(snap: Snap): string[] {
  return snap.claims.filter((c) => c.untilMs - snap.nowMs > CLAIM_MS + 10_000).map((c) => `L5: the claim on visit ${short(c.appointmentId)} ends in ${Math.round((c.untilMs - snap.nowMs) / 1000)} s (more than 60 s)`);
}

/** What the command did, as seen by the proxies (see model-real.ts). */
export interface StepCtx {
  /** A tick moved every clock of the run back by this much during the command. */
  shiftMs: number;
  nowMs: number;
  /** Rows that got a landed record `no_access` for a create (R3: the only way sent_at is cleared). */
  noAccessCreate: ReadonlySet<string>;
  /** Rows that got a landed record answering a write (create, patch, delete) with present, absent or refused. */
  definiteWrite: ReadonlySet<string>;
  /** Rows that got a landed record answering a get with present or absent. */
  getAnswered: ReadonlySet<string>;
}

export interface Evidence {
  /** begin answers `create`, per row, over the whole run. */
  createsHandedOut: ReadonlyMap<string, number>;
  /** Landed records `no_access` for a create, per row, over the whole run. */
  noAccessCreates: ReadonlyMap<string, number>;
}

/** INV-6: nothing disappears or changes identity; settled rows never change; sent_at and check_after move only as allowed. */
export function checkInv6(before: Snap, after: Snap, ctx: StepCtx): string[] {
  const out: string[] = [];
  const byId = new Map(after.rows.map((r) => [r.id, r]));
  for (const r0 of before.rows) {
    const r1 = byId.get(r0.id);
    const tag = `row ${r0.seq} of visit ${short(r0.appointment_id)}`;
    if (!r1) {
      out.push(`INV-6: ${tag} disappeared`);
      continue;
    }
    if (r1.appointment_id !== r0.appointment_id || r1.seq !== r0.seq || r1.calendar_id !== r0.calendar_id || r1.event_id !== r0.event_id) out.push(`INV-6: ${tag} changed its identity`);
    if ((r0.state === "gone" || r0.state === "released") && (r1.state !== r0.state || r1.gone_reason !== r0.gone_reason))
      out.push(`INV-6: ${tag} went from ${r0.state}/${r0.gone_reason} to ${r1.state}/${r1.gone_reason}`);
    if (r0.sent_at && !r1.sent_at && !ctx.noAccessCreate.has(r0.id)) out.push(`INV-6: ${tag} lost sent_at without a no_access record for its create (R3)`);
    const c0 = ms(r0.check_after);
    const c1 = ms(r1.check_after);
    // A row that became gone or released may clear its window (the rules of the settled states are checked above).
    if (c0 !== null && isLive(r0) && isLive(r1)) {
      const expected = c0 - ctx.shiftMs;
      if (c1 !== null && c1 < expected - 1) out.push(`INV-6: ${tag} check_after moved earlier (${r0.check_after} -> ${r1.check_after}, shift ${ctx.shiftMs} ms)`);
      // A window that has already passed constrains nothing (A1: nothing lands after SETTLE), so clearing it is fine;
      // clearing a window that is still open needs a definite answer to a write.
      if (c1 === null && expected > ctx.nowMs + 10_000 && !ctx.definiteWrite.has(r0.id))
        out.push(`INV-6: ${tag} check_after was cleared while its window was still open, without a definite answer to a write`);
    }
  }
  return out;
}

/** INV-8: a row becomes gone/absent only when no create or patch of that event may still land (a late delete may). */
export function checkInv8(before: Snap, after: Snap, fake: FakeLike): string[] {
  const out: string[] = [];
  const was = new Map(before.rows.map((r) => [r.id, r]));
  for (const r of after.rows) {
    if (r.state !== "gone" || r.gone_reason !== "absent") continue;
    const r0 = was.get(r.id);
    if (r0 && r0.state === "gone") continue;
    // A1: a write whose window has passed has landed or never will; it no longer holds a row back.
    const late = fake.pending.filter((p) => p.calendarId === r.calendar_id && p.eventId === r.event_id && (p.op === "create" || p.op === "patch") && p.deadlineMs > after.nowMs);
    if (late.length > 0) out.push(`INV-8: row ${r.seq} of visit ${short(r.appointment_id)} became gone/absent while a late ${late.map((p) => p.op).join(" and ")} of event ${r.event_id} is still to land`);
  }
  return out;
}

/** INV-9: a visit becomes failed only after a refused create, or an absent row after a create that no no_access record undid. */
export function checkInv9(before: Snap, after: Snap, ev: Evidence): string[] {
  const out: string[] = [];
  const was = new Map(before.visits.map((v) => [v.id, v]));
  for (const v of after.visits) {
    if (v.status !== "failed" || was.get(v.id)?.status === "failed") continue;
    const cur = after.rows.find((r) => r.id === v.current_event);
    const handed = cur ? (ev.createsHandedOut.get(cur.id) ?? 0) : 0;
    const noAccess = cur ? (ev.noAccessCreates.get(cur.id) ?? 0) : 0;
    const fine = cur && cur.state === "gone" && (cur.gone_reason === "refused" || (cur.gone_reason === "absent" && handed > noAccess));
    if (!fine)
      out.push(
        `INV-9: visit ${short(v.id)} became failed but its current row is ${cur ? `${cur.state}/${cur.gone_reason}` : "missing"} (creates handed out ${handed}, no_access records ${noAccess}): nothing was refused and no create is known to have been sent`,
      );
  }
  return out;
}

/** The status of a visit may only follow the edges this command may follow (spec section 2); a hold expires only once its time has passed. */
export function checkStatusFlow(before: Snap, after: Snap, edges: Edges, shiftMs = 0): string[] {
  const out: string[] = [];
  const was = new Map(before.visits.map((v) => [v.id, v]));
  for (const v of after.visits) {
    const v0 = was.get(v.id);
    if (!v0) continue;
    if (!reaches(v0.status, v.status, edges)) out.push(`status: visit ${short(v.id)} went from ${v0.status} to ${v.status}, which this command may not do`);
    if (v0.status === "held" && v.status === "expired") {
      const until = ms(v0.hold_expires_at);
      if (until === null || until - shiftMs > after.nowMs + 2000) out.push(`status: visit ${short(v.id)} expired before its hold time (${v0.hold_expires_at})`);
    }
  }
  return out;
}

/** INV-10: after a release no write to that event is sent or lands. `armed` maps an event key to the fake's counter at release time. */
export function checkInv10(armed: ReadonlyMap<string, number>, fake: FakeLike): string[] {
  const out: string[] = [];
  for (const [key, seq] of armed) {
    const [calendarId, eventId] = key.split("|") as [string, string];
    fake.calls.forEach((c, i) => {
      if (c[1] === calendarId && c[2] === eventId && (WRITE_OPS as readonly string[]).includes(c[0]) && (fake.callSeq[i] ?? 0) > seq)
        out.push(`INV-10: a ${c[0]} of event ${eventId} was sent after the row was released`);
    });
    for (const l of fake.landed)
      if (l.calendarId === calendarId && l.eventId === eventId && l.seq > seq) out.push(`INV-10: a late ${l.op} of event ${eventId} landed after the row was released`);
  }
  return out;
}

/** Everything that is checked after every command. */
export function checkEvery(before: Snap, after: Snap, fake: FakeLike, expected: readonly ExpectedVisit[], ctx: StepCtx, ev: Evidence, armed: ReadonlyMap<string, number>, edges: Edges = EDGES_NONE): string[] {
  return [
    ...checkInv1(after, fake),
    ...checkInv3(after, expected),
    ...checkInv6(before, after, ctx),
    ...checkInv8(before, after, fake),
    ...checkInv9(before, after, ev),
    ...checkInv10(armed, fake),
    ...checkStatusFlow(before, after, edges, ctx.shiftMs),
    ...checkClaims(after),
  ];
}

// ------------------------------------------------------------------------------------------------ per call (proxies)

/** INV-2: when follow confirms a visit the calendar held the current row's event with the visit's times. */
export function checkInv2(v: Pick<VisitRow, "id" | "starts_at" | "ends_at">, row: Pick<RowX, "calendar_id" | "event_id"> | null, event: StoredEvent | undefined): string | null {
  if (!row) return `INV-2: visit ${short(v.id)} became confirmed with no current row`;
  if (!event) return `INV-2: visit ${short(v.id)} became confirmed while event ${row.event_id} is not on calendar ${row.calendar_id}`;
  if (!sameInstant(event.startsAt, v.starts_at) || !sameInstant(event.endsAt, v.ends_at))
    return `INV-2: visit ${short(v.id)} became confirmed at ${v.starts_at} while the calendar shows ${event.startsAt}`;
  return null;
}

/** What `calendar_event_begin_service` may hand out given the row as it stood just before (R1, R13, settle window). */
export function checkBegin(pre: Pick<RowX, "check_after" | "release_refused_at" | "seq" | "appointment_id"> | null, action: string | undefined, nowMs: number): string[] {
  if (!pre || !action) return [];
  const tag = `row ${pre.seq} of visit ${short(pre.appointment_id)}`;
  const out: string[] = [];
  const handedOut = action === "create" || action === "get" || action === "patch" || action === "delete";
  const c = ms(pre.check_after);
  if (handedOut && c !== null && c > nowMs + 2000) out.push(`INV-6/window: begin handed out ${action} for ${tag} inside its settle window (check_after ${pre.check_after}); it must wait`);
  const refused = ms(pre.release_refused_at);
  if ((WRITE_OPS as readonly string[]).includes(action) && refused !== null && nowMs - refused < 10 * 60_000 - 2000)
    out.push(`R13: begin handed out ${action} for ${tag} within 10 minutes of a refused release`);
  return out;
}

/** R2: `present_late` is accepted only for a patch, with the seen times, and leaves the row exists with a window open. */
export function checkPresentLate(args: { op: string; seenStart: string | null; seenEnd: string | null }, accepted: boolean, rowAfter: RowX | null, nowMs: number): string[] {
  if (args.op !== "patch") return accepted ? [`R2: record accepted present_late for ${args.op}; only a patch may`] : [];
  if (!accepted) return [];
  if (!args.seenStart || !args.seenEnd) return ["R2: record accepted present_late without seen times"];
  if (!rowAfter) return ["R2: present_late left no row"];
  const out: string[] = [];
  if (rowAfter.state !== "exists") out.push(`R2: after present_late the row is ${rowAfter.state}, not exists`);
  if (!sameInstant(rowAfter.seen_starts_at, args.seenStart)) out.push("R2: after present_late the row's seen times are not the sent times");
  const c = ms(rowAfter.check_after);
  if (c === null || c <= nowMs) out.push("R2: after present_late the row has no settle window open");
  return out;
}

/** R12: the caller's words follow from what the database shows, never from the request alone. */
export function wordsOf(status: string, calendar: string | undefined): "held" | "booked" | "pending" | "needs_person" | "other" {
  if (status === "held") return "held";
  if (status !== "confirmed") return "other";
  if (calendar === "syncing") return "pending";
  if (calendar === "needs_person") return "needs_person";
  return "booked";
}

// ------------------------------------------------------------------------------------------------ after the drain

export interface DrainCtx {
  /** Ledger rows whose event a person changed or deleted in Google since the row last converged. */
  editedRows: ReadonlySet<string>;
  /** Visits whose current row may be null by R9 (no connection when confirmed or last moved, or a person released it). */
  nullOk: ReadonlySet<string>;
}

/** A dead connection (`private.connection_dead`, M:589): replaced, revoked or in error, or connected with 30 minutes of trouble and three failed attempts. */
export function deadByUnavailability(c: ConnRow, nowMs: number): boolean {
  if (c.status !== "connected") return true;
  const since = ms(c.unavailable_since);
  return since !== null && since < nowMs - 30 * 60_000 && c.unavailable_count >= 3;
}

/** INV-4, INV-7, L1, L2, L3 and the Q7 assertion of L4, after the drain. */
export function checkDrain(snap: Snap, fake: FakeLike, ctx: DrainCtx): string[] {
  const out: string[] = [];
  const dead = new Set(snap.conns.filter((c) => deadByUnavailability(c, snap.nowMs)).map((c) => c.id));
  for (const v of snap.visits) {
    const rows = snap.rows.filter((r) => r.appointment_id === v.id);
    const cur = rows.find((r) => r.id === v.current_event) ?? null;
    const tag = `visit ${short(v.id)} (${v.status})`;
    const cal = snap.calendar.get(v.id);
    if (v.status === "pending_external") out.push(`INV-4/L1: ${tag} is still pending_external after the drain`);
    for (const r of rows) {
      const rtag = `row ${r.seq} of ${tag} (${r.state}${r.gone_reason ? `/${r.gone_reason}` : ""})`;
      if (isLive(r) && hasWriteStep(r)) out.push(`INV-4: ${rtag} still has the write step_op ${r.step_op}`);
      if (isLive(r) && !isConverged(v, r) && !r.needs_person) out.push(`INV-4/L2: ${rtag} is live and neither converged nor asking a person`);
      if (isWanted(v, r) && isConverged(v, r) && !ctx.editedRows.has(r.id)) {
        const e = fake.event(r.calendar_id, r.event_id);
        if (!e || !sameInstant(e.startsAt, v.starts_at) || !sameInstant(e.endsAt, v.ends_at))
          out.push(`INV-4: ${rtag} reads converged but the calendar has ${e ? `${e.startsAt} to ${e.endsAt}` : "no event"} (visit ${v.starts_at} to ${v.ends_at})`);
      }
      if (isLive(r) && dead.has(r.connection_id) && !r.needs_person) out.push(`L4/Q7: ${rtag} is live on a connection that stays dead and does not ask a person`);
    }
    if (cal === "syncing" && v.status !== "reconciliation_required") out.push(`L2: ${tag} still reads syncing after the drain`);

    // INV-7
    const ignored = new Set(rows.filter((r) => (isLive(r) && r.needs_person) || r.state === "released").map(rowKey));
    const events = fake.eventsWithPrefix(hexOf(v.id)).filter((e) => !ignored.has(`${e.calendarId}|${e.event.id}`));
    if (v.status === "cancelled" || v.status === "failed" || v.status === "expired") {
      if (events.length > 0) out.push(`INV-7: ${tag} still has ${events.length} event(s) on the calendar: ${events.map((e) => e.event.id).join(", ")}`);
    } else if (v.status === "confirmed" || v.status === "completed" || v.status === "no_show") {
      if (!(cur && ctx.editedRows.has(cur.id))) {
        if (cur === null && v.current_event === null) {
          if (!ctx.nullOk.has(v.id)) out.push(`INV-7/R9: ${tag} has no current row although it had a calendar and nobody released the row`);
        } else if (cur && isConverged(v, cur)) {
          // A converged current row that asks a person is still the visit's own event: only the OTHER asking rows are set aside.
          const own = rowKey(cur);
          const here = fake.eventsWithPrefix(hexOf(v.id)).filter((e) => {
            const k = `${e.calendarId}|${e.event.id}`;
            return k === own ? !(cur.state === "released") : !ignored.has(k);
          });
          if (here.length !== 1 || `${here[0]!.calendarId}|${here[0]!.event.id}` !== own)
            out.push(`INV-7: ${tag} has a converged current row but ${here.length} event(s) on the calendar (${here.map((e) => e.event.id).join(", ") || "none"})`);
        } else if (cal !== "needs_person") {
          out.push(`INV-7/L3: ${tag} has no converged current row (${cur ? `${cur.state}/${cur.gone_reason}` : "missing"}) and nobody is asked (it reads ${cal})`);
        }
      }
    }

    // L4 (Q7): a visit with a live row on a connection that stays dead reads needs_person or none; for rr only, syncing.
    const onDead = rows.some((r) => isLive(r) && dead.has(r.connection_id)) || (cur !== null && cur.state === "gone" && dead.has(cur.connection_id) && (cur.gone_reason === "refused" || cur.gone_reason === "never_sent") && ["confirmed", "completed", "no_show", "reconciliation_required"].includes(v.status));
    if (onDead && !(cal === "needs_person" || cal === "none" || (v.status === "reconciliation_required" && cal === "syncing")))
      out.push(`L4/Q7: ${tag} is on a connection that stays dead and reads ${cal}, not needs_person or none`);
  }
  return out;
}

/** INV-11: the rows of a visit that reads needs_person on which one release by an owner must succeed (R5 and the live rows). */
export function releaseCandidates(snap: Snap, visitId: string): string[] {
  const v = snap.visits.find((x) => x.id === visitId);
  if (!v) return [];
  const rows = snap.rows.filter((r) => r.appointment_id === visitId);
  const ids = rows.filter((r) => isLive(r) && r.needs_person).map((r) => r.id);
  const cur = rows.find((r) => r.id === v.current_event);
  if (cur && cur.state === "gone" && (cur.gone_reason === "refused" || cur.gone_reason === "never_sent") && ["confirmed", "completed", "no_show"].includes(v.status)) ids.push(cur.id);
  return ids;
}

/** Could a release of this row succeed right now (spec section 6: R5 or live and needs_person; not R6; not the current row of a pending visit)? */
export function releaseShouldSucceed(snap: Snap, rowId: string): { ok: boolean; why: string } {
  const r = snap.rows.find((x) => x.id === rowId);
  const v = r ? snap.visits.find((x) => x.id === r.appointment_id) : undefined;
  if (!r || !v) return { ok: false, why: "no such row" };
  const current = v.current_event === r.id;
  const r5 = current && ["confirmed", "completed", "no_show"].includes(v.status) && r.state === "gone" && (r.gone_reason === "refused" || r.gone_reason === "never_sent");
  const live = isLive(r) && r.needs_person;
  if (!(r5 || live)) return { ok: false, why: "not a row that needs a person" };
  if (current && v.status === "pending_external") return { ok: false, why: "the current row of a pending visit" };
  // R6: with a write step_op and no live claim, release applies R1 first (the step_op goes, check_after becomes the later
  // of itself and step_until + SETTLE); it is refused only if what is left still stands. With a live claim, or no
  // step_until to count from, the write may still be ahead.
  if (isLive(r)) {
    const c = ms(r.check_after);
    const until = ms(r.step_until);
    const claimed = snap.claims.some((k) => k.appointmentId === v.id && k.untilMs >= snap.nowMs);
    const settles = until === null ? Infinity : until + SETTLE_MS;
    const writing = hasWriteStep(r) && (claimed || settles > snap.nowMs);
    if (writing || (c !== null && c > snap.nowMs)) return { ok: false, why: "R6: a write may still land" };
  }
  return { ok: true, why: r5 ? "R5" : "live and needs a person" };
}
