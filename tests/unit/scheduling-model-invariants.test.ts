import { describe, expect, it } from "vitest";
import {
  checkInv2,
  checkStatusFlow,
  deadByUnavailability,
  EDGES_CANCEL,
  EDGES_CONFIRM,
  EDGES_JOB,
  EDGES_NONE,
  type ConnRow,
  type Snap,
  type VisitRow,
} from "../support/model-invariants";

/**
 * After P26 the pure checkers are the status edges, the 30-minute rule for a connection that cannot be used, and INV-2.
 * The ledger checkers (claims, steps, settle windows) went with the ledger; the drain rules live in the model test.
 */

const NOW = Date.parse("2030-06-01T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const START = iso(NOW + 2 * 86_400_000);
const END = iso(NOW + 2 * 86_400_000 + 3_600_000);
const V = "11111111-1111-1111-1111-111111111111";

const visit = (over: Partial<VisitRow> = {}): VisitRow => ({ id: V, staff_id: "s1", status: "confirmed", starts_at: START, ends_at: END, hold_expires_at: null, finished_at: null, ...over });
const conn = (over: Partial<ConnRow> = {}): ConnRow => ({ id: "c1", staff_id: "s1", status: "connected", unavailable_since: null, unavailable_count: 0, ...over });
const snap = (over: Partial<Snap> = {}): Snap => ({ visits: [visit()], conns: [conn()], nowMs: NOW, ...over });

describe("INV-2: confirmed only when the calendar holds the visit's times", () => {
  it("flags a missing event and a wrong time", () => {
    const v = visit();
    const good = { id: `${V.replaceAll("-", "")}00`, startsAt: START, endsAt: END, summary: "x", location: null };
    expect(checkInv2(v, good)).toBeNull();
    expect(checkInv2(v, undefined)).toMatch(/not on the calendar/);
    expect(checkInv2(v, { ...good, startsAt: iso(NOW) })).toMatch(/calendar shows/);
  });
});

describe("status edges per command, and dead connections", () => {
  const was = snap({ visits: [visit({ status: "confirmed" }), visit({ id: "22222222-2222-2222-2222-222222222222", status: "held", hold_expires_at: iso(NOW + 3_600_000) })] });
  const now = (a: string, b: string) => snap({ visits: [visit({ status: a as never }), visit({ id: "22222222-2222-2222-2222-222222222222", status: b as never, hold_expires_at: null })] });

  it("a job, a tick or a release cannot cancel, finish or confirm a visit it did not touch", () => {
    expect(checkStatusFlow(was, now("cancelled", "held"), EDGES_JOB)[0]).toMatch(/confirmed to cancelled/);
    expect(checkStatusFlow(was, now("completed", "held"), EDGES_JOB)[0]).toMatch(/confirmed to completed/);
    expect(checkStatusFlow(was, now("confirmed", "confirmed"), EDGES_JOB)[0]).toMatch(/held to confirmed/);
    expect(checkStatusFlow(was, now("confirmed", "held"), EDGES_NONE)).toEqual([]);
    expect(checkStatusFlow(was, now("confirmed", "cancelled"), EDGES_NONE)[0]).toMatch(/held to cancelled/);
  });

  it("a confirm may settle its own visit and a cancel may cancel; a hold expires only after its time", () => {
    expect(checkStatusFlow(was, now("confirmed", "pending_external"), EDGES_CONFIRM)).toEqual([]);
    expect(checkStatusFlow(was, now("cancelled", "held"), EDGES_CANCEL)).toEqual([]);
    expect(checkStatusFlow(was, now("confirmed", "expired"), EDGES_JOB)[0]).toMatch(/expired before its hold time/);
    const later = { ...now("confirmed", "expired"), nowMs: NOW + 2 * 3_600_000 };
    expect(checkStatusFlow(was, later, EDGES_JOB)).toEqual([]);
  });

  it("a replaced, revoked or errored connection is dead; a healthy one only after 30 minutes and 3 tries", () => {
    expect(deadByUnavailability(conn({ status: "replaced" }), NOW)).toBe(true);
    expect(deadByUnavailability(conn({ status: "revoked" }), NOW)).toBe(true);
    expect(deadByUnavailability(conn(), NOW)).toBe(false);
    expect(deadByUnavailability(conn({ unavailable_since: iso(NOW - 31 * 60_000), unavailable_count: 3 }), NOW)).toBe(true);
    expect(deadByUnavailability(conn({ unavailable_since: iso(NOW - 10 * 60_000), unavailable_count: 3 }), NOW)).toBe(false);
  });
});
