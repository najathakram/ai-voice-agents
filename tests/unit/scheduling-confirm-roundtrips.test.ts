import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { confirmVisit } from "@/modules/scheduling/book";
import type { CalendarProvider, CalendarResolver, ProviderOutcome } from "@/modules/scheduling/provider";

/**
 * P59: what one dashboard confirm asks of the database and the calendar, and in what order. Reads and writes that do not
 * depend on each other run together; the hold, the overlap check (both in the `appointment_confirm` function), the
 * backoff gate, the calendar write and "confirmed only after the write is recorded" keep their order.
 */

const T = "11111111-1111-1111-1111-111111111111";
const V = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const C = "c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1";
const START = "2026-12-20T15:00:00.000Z";
const END = "2026-12-20T16:00:00.000Z";

type Step = { op: string; at: "start" | "end" };

function world(opts: { backoff?: boolean; google?: ProviderOutcome<{ eventId: string; startsAt: string; endsAt: string }>; stateStatus?: string }) {
  const log: Step[] = [];
  const op = async <R>(name: string, answer: R): Promise<R> => {
    log.push({ op: name, at: "start" });
    await new Promise((r) => setTimeout(r, 5));
    log.push({ op: name, at: "end" });
    return answer;
  };
  const state = (status: string) => ({ id: V, status, staff_id: "s", starts_at: START, ends_at: END, calendar: status === "confirmed" ? "synced" : "syncing", gen: 0 });
  const service = {
    rpc: (name: string) => {
      switch (name) {
        case "calendar_sync_load_service":
          return op("load", { data: { status: "pending_external", gen: 0, version: 1, synced_version: null, sync_problem: null, connection_id: C, calendar_id: "cal", connection_status: "connected", starts_at: START, ends_at: END, time_zone: "UTC", summary: "Visit", location: null }, error: null });
        case "calendar_sync_backoff_service":
          return op("backoff", { data: opts.backoff === true, error: null });
        case "calendar_sync_record_service":
          return op("record", { data: { recorded: true }, error: null });
        case "calendar_sync_note_service":
          return op("note", { data: true, error: null });
        case "appointment_state_service":
          return op("state", { data: state(opts.stateStatus ?? "confirmed"), error: null });
        default:
          throw new Error(`unexpected rpc ${name}`);
      }
    },
  } as unknown as SupabaseClient;
  const user = { rpc: () => op("confirm", { data: { ...state("pending_external"), needs_external: true }, error: null }) } as unknown as SupabaseClient;
  const google = opts.google ?? { kind: "ok" as const, value: { eventId: "e", startsAt: START, endsAt: END } };
  const provider = { createEvent: () => op("google", google) } as unknown as CalendarProvider;
  const resolve: CalendarResolver = {
    forStaff: async () => ({ kind: "none" }),
    forConnection: () => op("connection", { kind: "ready" as const, handle: { connectionId: C, calendarId: "cal", provider } }),
  };
  const idx = (name: string, at: Step["at"]) => log.findIndex((s) => s.op === name && s.at === at);
  const together = (a: string, b: string) => idx(a, "start") < idx(b, "end") && idx(b, "start") < idx(a, "end");
  const ops = () => [...new Set(log.map((s) => s.op))];
  return { service, user, resolve, log, idx, together, ops };
}

describe("a dashboard confirm", () => {
  it("asks for the same eight things as before (any order), and the independent ones together", async () => {
    const w = world({});
    const r = await confirmVisit({ user: w.user, service: w.service, resolve: w.resolve }, T, V);
    expect(r).toMatchObject({ ok: true, status: "confirmed" });
    expect([...w.ops()].sort()).toEqual(["backoff", "confirm", "connection", "google", "load", "note", "record", "state"]);
    expect(w.together("backoff", "connection")).toBe(true);
    expect(w.together("record", "note")).toBe(true);
  });

  it("keeps the order that matters: the calendar write ends before it is recorded, and the answer is read last", async () => {
    const w = world({});
    await confirmVisit({ user: w.user, service: w.service, resolve: w.resolve }, T, V);
    expect(w.idx("confirm", "end")).toBeLessThan(w.idx("load", "start"));
    expect(w.idx("load", "end")).toBeLessThan(w.idx("backoff", "start"));
    expect(w.idx("backoff", "end")).toBeLessThan(w.idx("google", "start"));
    expect(w.idx("connection", "end")).toBeLessThan(w.idx("google", "start"));
    expect(w.idx("google", "end")).toBeLessThan(w.idx("record", "start"));
    expect(w.idx("record", "end")).toBeLessThan(w.idx("state", "start"));
    expect(w.idx("note", "end")).toBeLessThan(w.idx("state", "start"));
  });

  it("a connection in backoff makes no calendar call and records nothing", async () => {
    const w = world({ backoff: true, stateStatus: "pending_external" });
    const r = await confirmVisit({ user: w.user, service: w.service, resolve: w.resolve }, T, V);
    expect(r).toMatchObject({ ok: false, code: "calendar_unavailable" });
    expect(w.ops()).not.toContain("google");
    expect(w.ops()).not.toContain("record");
  });

  it("a calendar that does not answer is not recorded and the visit is not called booked", async () => {
    const w = world({ google: { kind: "unknown", timedOut: true }, stateStatus: "pending_external" });
    const r = await confirmVisit({ user: w.user, service: w.service, resolve: w.resolve }, T, V);
    expect(r).toMatchObject({ ok: false, code: "calendar_unavailable" });
    expect(w.ops()).not.toContain("record");
  });
});
