import type { StoredEvent } from "./fake-calendar";

/**
 * The pure rules left of the S2 invariants after P26 (decision O2): the status edges a command may follow, the 30-minute
 * rule for a connection that cannot be used, and INV-2 (a confirmed visit's event is at the visit's times). The ledger
 * rules (claims, steps, settle windows, rows) went with the ledger; the drain rules now live in the model test itself.
 * Nothing here touches a database or the network.
 */

export type Status = "held" | "pending_external" | "confirmed" | "reconciliation_required" | "failed" | "expired" | "cancelled" | "completed" | "no_show";

export interface VisitRow {
  id: string;
  staff_id: string;
  status: Status;
  starts_at: string;
  ends_at: string;
  hold_expires_at: string | null;
  finished_at: string | null;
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
  conns: ConnRow[];
  /** The test machine's clock when the snapshot was read. */
  nowMs: number;
}

export const ms = (v: string | null | undefined): number | null => {
  if (!v) return null;
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : null;
};
export const short = (id: string) => id.slice(0, 8);
const sameInstant = (a: string | null | undefined, b: string | null | undefined) => {
  const x = ms(a);
  const y = ms(b);
  return x !== null && y !== null && x === y;
};

export type Edges = Partial<Record<Status, readonly Status[]>>;

/** The edges one kind of command may follow. A visit may follow zero or more of them inside one command. */
export const EDGES_NONE: Edges = {};
export const EDGES_CONFIRM: Edges = {
  held: ["pending_external", "confirmed", "reconciliation_required", "failed"],
  pending_external: ["confirmed", "reconciliation_required", "failed"],
};
/** The job: holds expire, a waiting booking is confirmed or goes to a person, a person's case resolves. */
export const EDGES_JOB: Edges = {
  held: ["expired"],
  pending_external: ["confirmed", "reconciliation_required"],
  reconciliation_required: ["confirmed"],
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

/** The status of a visit may only follow the edges this command may follow; a hold expires only once its time has passed. */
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

/** INV-2: when a visit is confirmed the calendar holds an event with the visit's times. */
export function checkInv2(v: Pick<VisitRow, "id" | "starts_at" | "ends_at">, event: StoredEvent | undefined): string | null {
  if (!event) return `INV-2: visit ${short(v.id)} is confirmed and synced while its event is not on the calendar`;
  if (!sameInstant(event.startsAt, v.starts_at) || !sameInstant(event.endsAt, v.ends_at))
    return `INV-2: visit ${short(v.id)} is confirmed at ${v.starts_at} while the calendar shows ${event.startsAt}`;
  return null;
}

/** A replaced, revoked or errored connection is dead; a connected one only after 30 minutes of trouble and three failed attempts. */
export function deadByUnavailability(c: ConnRow, nowMs: number): boolean {
  if (c.status !== "connected") return true;
  const since = ms(c.unavailable_since);
  return since !== null && since < nowMs - 30 * 60_000 && c.unavailable_count >= 3;
}
