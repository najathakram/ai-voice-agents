import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "./scheduling-world";
import { hexOf } from "./scheduling-world";

/**
 * INV-2 (a visit becomes confirmed only with its event on the calendar, with its times), checked where a visit becomes
 * confirmed: the service client is wrapped so every answer of the record function is seen. What the calendar showed is
 * copied in the same tick the answer arrives, because the check itself needs database reads: a person who deletes the
 * event a moment later (the next step of a run) must not look like a confirmation without an event.
 */
export function watchConfirmations(opts: { db: SupabaseClient; getEnv: () => Env; seen: Map<string, string>; fail: (message: string) => void }) {
  const { db, seen, fail } = opts;
  /** Await these before the next step of a run: each one is a check still reading the database. */
  const proofChecks: Array<Promise<void>> = [];
  const service = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== "rpc") return Reflect.get(target, prop, receiver);
      return async (fn: string, args?: Record<string, unknown>) => {
        const res = await target.rpc(fn, args);
        const d = res.data as { id?: string; status?: string; starts_at?: string; recorded?: boolean; gen?: number; connection_id?: string } | null;
        if (fn === "calendar_sync_record_service" && d && d.recorded === true && typeof d.id === "string" && d.status === "confirmed" && seen.get(d.id) !== "confirmed") {
          const id = d.id;
          const startsAt = d.starts_at;
          const { gen, connection_id: connectionId } = d;
          seen.set(id, "confirmed");
          const env = opts.getEnv();
          const shown = new Map(env.fake.eventsWithPrefix(hexOf(id)).map(({ calendarId, event }) => [`${calendarId}\u0000${event.id}`, event.startsAt]));
          proofChecks.push(
            (async () => {
              const { data } = await db.from("appointments").select("status, starts_at, calendar_event_gen, calendar_connection_id").eq("id", id).single();
              const v = (data ?? null) as { status: string; starts_at: string; calendar_event_gen: number; calendar_connection_id: string | null } | null;
              // The visit moved on (a move, a cancel) before the check ran: the proof of that moment is gone with the moment.
              if (!v || v.status !== "confirmed" || v.calendar_event_gen !== gen || v.calendar_connection_id !== connectionId || (startsAt && Date.parse(v.starts_at) !== Date.parse(startsAt))) return;
              const conn = v.calendar_connection_id ? ((await db.from("calendar_connections").select("provider_calendar_id").eq("id", v.calendar_connection_id).single()).data as { provider_calendar_id: string } | null) : null;
              if (!conn || !v.calendar_connection_id) return; // confirmed with no calendar: nothing to prove
              const at = shown.get(`${env.fr.scopedCalendarId(v.calendar_connection_id, conn.provider_calendar_id)}\u0000${hexOf(id) + v.calendar_event_gen.toString(16).padStart(2, "0")}`);
              if (at === undefined || (startsAt && Date.parse(at) !== Date.parse(startsAt))) fail(`INV-2: visit ${id} became confirmed without its event with its times (event ${at ?? "missing"}, visit ${startsAt})`);
            })(),
          );
        }
        return res;
      };
    },
  }) as SupabaseClient;
  return { service, proofChecks };
}
