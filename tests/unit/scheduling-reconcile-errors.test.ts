import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { CalendarProvider, CalendarResolver, ListedEvent, ProviderOutcome } from "@/modules/scheduling/provider";
import { eventIdFor, reconcileCalendar } from "@/modules/scheduling/sync";

/**
 * P26 review 1, B1 (fail closed): a pass that cannot read what the planner depends on (the connections, the visits)
 * decides nothing and counts an error. Missing data is never "nothing exists". A stub service answers each table; a stub
 * provider records every write it is asked for.
 */

const T = "11111111-1111-1111-1111-111111111111";
const V1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const C1 = "c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1";
const CAL = "cal-a";
const NOW = new Date("2026-12-11T12:00:00.000Z");
const START = "2026-12-20T15:00:00.000Z";
const END = "2026-12-20T16:00:00.000Z";

type Answer = { data: unknown; error: { message: string } | null };
const fail: Answer = { data: null, error: { message: "canceling statement due to statement timeout" } };

/** A chainable stand-in for `service.from(table).select(...).eq(...)...`: every call returns itself, awaiting answers the table. */
type RpcCall = { name: string; args: Record<string, unknown> };
function stubService(tables: Record<string, Answer>, loads?: Answer | Answer[], rpcLog?: RpcCall[]): SupabaseClient {
  let nth = 0;
  const chain = (answer: Answer): unknown =>
    new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === "then") return (ok: (a: Answer) => unknown) => Promise.resolve(answer).then(ok);
          return () => chain(answer);
        },
      },
    );
  return {
    from: (table: string) => chain(tables[table] ?? { data: [], error: null }),
    rpc: (name: string, args: Record<string, unknown> = {}) => {
      rpcLog?.push({ name, args });
      if (name !== "calendar_sync_load_service" || !loads) return Promise.resolve({ data: null, error: null });
      // One answer per read, the last repeated: the row as it was just before the delete, then just after it.
      return Promise.resolve(Array.isArray(loads) ? loads[Math.min(nth++, loads.length - 1)]! : loads);
    },
  } as unknown as SupabaseClient;
}

function stubProvider(events: ListedEvent[]) {
  const calls = { delete: 0, patch: 0, create: 0, get: 0 };
  const ok = <T>(value: T): ProviderOutcome<T> => ({ kind: "ok", value });
  const provider: CalendarProvider = {
    freeBusy: async () => ok({ busy: [] }),
    createEvent: async () => {
      calls.create += 1;
      return { kind: "unknown" };
    },
    getEvent: async () => {
      calls.get += 1;
      return { kind: "unknown" };
    },
    patchEvent: async () => {
      calls.patch += 1;
      return { kind: "unknown" };
    },
    listEvents: async () => ok({ events, nextPageToken: null }),
    deleteEvent: async () => {
      calls.delete += 1;
      return ok(null);
    },
  };
  const resolve: CalendarResolver = {
    forConnection: async () => ({ kind: "ready", handle: { connectionId: C1, calendarId: CAL, provider } }),
  } as unknown as CalendarResolver;
  return { calls, resolve };
}

const listed = (): ListedEvent => ({ id: eventIdFor(V1, 0), cancelled: false, startsAt: START, endsAt: END, tenant: T, version: 4 });
const row = (over: Record<string, unknown> = {}) => ({
  id: V1,
  status: "confirmed",
  calendar_connection_id: C1,
  calendar_event_gen: 0,
  sync_version: 4,
  synced_version: 4,
  sync_problem: null,
  starts_at: START,
  ends_at: END,
  ...over,
});
const conn = { id: C1, provider_calendar_id: CAL, account_email: "a@example.test" };

async function pass(tables: Record<string, Answer>, loads?: Answer | Answer[]) {
  const { calls, resolve } = stubProvider([listed()]);
  const rpcLog: RpcCall[] = [];
  const result = await reconcileCalendar({ service: stubService(tables, loads, rpcLog), resolve }, T, CAL, C1, { now: () => NOW });
  return { calls, result, rpcLog };
}

describe("a pass that cannot read what it plans from decides nothing (B1)", () => {
  it("control: every read answers, the visit is on this calendar and in step: no write, no error", async () => {
    const { calls, result } = await pass({ calendar_connections: { data: [conn], error: null }, appointments: { data: [row()], error: null } });
    expect(calls).toMatchObject({ delete: 0, patch: 0, create: 0 });
    expect(result.errors).toBe(0);
  });

  const noCalendar = { calendar_connections: { data: [conn], error: null }, appointments: { data: [row({ calendar_connection_id: null })], error: null } };
  /** What `calendar_sync_load_service` answers for the visit just before a no-calendar delete (P26-F1). */
  const loaded = (connectionId: string | null, over: Record<string, unknown> = {}): Answer => ({
    data: { status: "confirmed", gen: 0, version: 4, synced_version: 4, connection_id: connectionId, calendar_id: connectionId === null ? null : connectionId === C1 ? CAL : "cal-b", starts_at: START, ends_at: END, ...over },
    error: null,
  });
  const C2 = "d2d2d2d2-d2d2-d2d2-d2d2-d2d2d2d2d2d2";
  const twoCalendars = { calendar_connections: { data: [conn, { id: C2, provider_calendar_id: "cal-b", account_email: "b@example.test" }], error: null }, appointments: { data: [row({ calendar_connection_id: null })], error: null } };

  it("control: a live visit that has no connection, read again just before the delete and still without one, has its event on this calendar deleted", async () => {
    const { calls, result } = await pass(noCalendar, loaded(null));
    expect(calls.delete).toBe(1);
    expect(result.errors).toBe(0);
  });

  it("P26-F1: a visit that has a connection again when the row is read just before the delete keeps its event (the generation cannot move at 255)", async () => {
    const { calls } = await pass(noCalendar, loaded(C1));
    expect(calls.delete).toBe(0);
  });

  it("P26-F1 m3: a delete that is skipped because the row has a connection again is not counted as a write", async () => {
    const { result } = await pass(noCalendar, loaded(C1));
    expect(result.writes).toBe(0);
  });

  it("P26-F1 m2: a visit that has a connection again on ANOTHER calendar still has this calendar's copy deleted (it would stay forever)", async () => {
    const { calls, result } = await pass(twoCalendars, loaded(C2));
    expect(calls.delete).toBe(1);
    expect(result.errors).toBe(0);
  });

  it("P26-F1 m2: an older copy of a visit whose new generation is synced on this calendar is deleted; one not yet synced is kept", async () => {
    const synced = await pass(noCalendar, loaded(C1, { gen: 1, synced_version: 4 }));
    expect(synced.calls.delete).toBe(1);
    const waiting = await pass(noCalendar, loaded(C1, { gen: 1, synced_version: null }));
    expect(waiting.calls.delete).toBe(0);
    expect(waiting.result.errors).toBe(0);
  });

  it("P26-F1 m4: an answer that has no connection_id at all is unknown, not 'no calendar': nothing is deleted and an error is counted", async () => {
    const answer = loaded(null);
    delete (answer.data as Record<string, unknown>).connection_id;
    const { calls, result } = await pass(noCalendar, answer);
    expect(calls.delete).toBe(0);
    expect(result.errors).toBeGreaterThanOrEqual(1);
  });

  it("P26-F1 m4: an answer that has no status, generation or version is unknown too", async () => {
    for (const key of ["status", "gen", "version"]) {
      const answer = loaded(null);
      delete (answer.data as Record<string, unknown>)[key];
      const { calls, result } = await pass(noCalendar, answer);
      expect(calls.delete, key).toBe(0);
      expect(result.errors, key).toBeGreaterThanOrEqual(1);
    }
  });

  it("P26-F1 m1: if the visit gets its calendar back between the read and the delete, the lost current event is asked about, not forgotten", async () => {
    const { calls, result, rpcLog } = await pass(noCalendar, [loaded(null), loaded(C1)]);
    expect(calls.delete).toBe(1);
    expect(result.errors).toBeGreaterThanOrEqual(1);
    const asks = rpcLog.filter((c) => c.name === "calendar_sync_record_service" && c.args.p_kind === "problem");
    expect(asks).toHaveLength(1);
    expect(asks[0]!.args.p_problem).toBe("removed_in_google");
  });

  it("P26-F1 m1: a delete that was right (still no connection after it) asks nothing", async () => {
    const { rpcLog, result } = await pass(noCalendar, [loaded(null), loaded(null)]);
    expect(rpcLog.filter((c) => c.name === "calendar_sync_record_service")).toHaveLength(0);
    expect(result.errors).toBe(0);
  });

  it("P26-F1: a failed read of the row just before the no-calendar delete deletes nothing and counts an error (L-048)", async () => {
    const { calls, result } = await pass(noCalendar, fail);
    expect(calls.delete).toBe(0);
    expect(result.errors).toBeGreaterThanOrEqual(1);
  });

  it("P26-F1: an unreadable answer (no row) before the no-calendar delete deletes nothing and counts an error", async () => {
    const { calls, result } = await pass(noCalendar, { data: null, error: null });
    expect(calls.delete).toBe(0);
    expect(result.errors).toBeGreaterThanOrEqual(1);
  });

  it("a failed connections read during a pass deletes nothing and counts an error", async () => {
    const { calls, result } = await pass({ calendar_connections: fail, appointments: { data: [row()], error: null } });
    expect(calls.delete).toBe(0);
    expect(calls.patch).toBe(0);
    expect(result.errors).toBeGreaterThanOrEqual(1);
  });

  it("a visit whose connection is missing from the connections answer is unknown, not 'no calendar': nothing is deleted", async () => {
    const { calls } = await pass({ calendar_connections: { data: [{ ...conn, id: "d2d2d2d2-d2d2-d2d2-d2d2-d2d2d2d2d2d2" }], error: null }, appointments: { data: [row()], error: null } });
    expect(calls.delete).toBe(0);
    expect(calls.patch).toBe(0);
  });

  it("a failed visits read (this calendar's or the named ones) writes nothing and counts an error", async () => {
    const { calls, result } = await pass({ calendar_connections: { data: [conn], error: null }, appointments: fail });
    expect(calls).toMatchObject({ delete: 0, patch: 0, create: 0 });
    expect(result.errors).toBeGreaterThanOrEqual(1);
  });
});
