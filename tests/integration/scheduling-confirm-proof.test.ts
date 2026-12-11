/**
 * P26 CI failure on 3c1535d: scheduling-ledger.property.test.ts "P1 findable" seeds 1003 and 1006 reported INV-2 ("became
 * confirmed without its event") for a visit the engine had confirmed correctly. Both runs began with a person deleting the
 * event: the proof check read the calendar after two database reads, the person's delete came first. The engine was right
 * (the create answered 2xx, then the record function confirmed); the check was wrong. The proof is now taken from what the
 * calendar showed when the record was answered.
 */
import { describe, expect, it } from "vitest";
import { confirmVisit } from "@/modules/scheduling/book";
import { watchConfirmations } from "../support/confirm-proof";
import type { Env } from "../support/scheduling-world";
import { db, defineWorld, hold } from "../support/scheduling-world";

const w = defineWorld("sched-proof", { firstDay: 40 });

/** `afterRecord` runs in the same tick the record function's answer reaches the engine (the next step of a run). */
function setup(afterRecord?: (env: Env, answer: { id?: string; recorded?: boolean; status?: string }) => void) {
  const failures: string[] = [];
  const ref: { env?: Env } = {};
  const watch = watchConfirmations({ db, getEnv: () => ref.env!, seen: new Map(), fail: (m) => void failures.push(m) });
  const service = new Proxy(watch.service, {
    get(target, prop, receiver) {
      if (prop !== "rpc") return Reflect.get(target, prop, receiver);
      return async (fn: string, args?: Record<string, unknown>) => {
        const res = await target.rpc(fn, args);
        if (fn === "calendar_sync_record_service" && res.data) afterRecord?.(ref.env!, res.data as { id?: string; recorded?: boolean; status?: string });
        return res;
      };
    },
  }) as typeof db;
  const env = w.makeEnv({ service });
  ref.env = env;
  return { env, failures, watch };
}

describe("INV-2 proof is taken when the record is answered", () => {

  it("an event a person deletes right after the confirm is not a confirmation without an event", async () => {
    let removed = 0;
    let staff = "";
    const { env, failures, watch } = setup((e, answer) => {
      // A person deletes the event the instant the engine hears "confirmed", before the check has read the database.
      if (answer.recorded === true && answer.status === "confirmed" && answer.id && e.fake.remove(e.calOf(staff), w.eventId(answer.id, 0))) removed += 1;
    });
    staff = await env.newStaff(true);
    const h = await hold(w, env, staff, w.slot(15));
    await confirmVisit(env.deps(), w.tenantId, h.id);
    await Promise.all(watch.proofChecks.splice(0));
    expect(removed).toBe(1);
    expect(failures).toEqual([]);
  }, 60_000);

  it("control: a confirmation recorded with no event on the calendar is still reported", async () => {
    const { env, failures, watch } = setup();
    const staff = await env.newStaff(true);
    const h = await hold(w, env, staff, w.slot(18));
    env.fake.failAlways("create", "unknown_before_apply");
    expect((await confirmVisit(env.deps(), w.tenantId, h.id)).ok).toBe(false); // waiting: no event
    env.fake.clearFaults();
    const row = await w.row(h.id);
    const s = await w.sync(h.id);
    const r = await env.deps().service.rpc("calendar_sync_record_service", {
      p_tenant_id: w.tenantId,
      p_id: h.id,
      p_version: s.version,
      p_connection_id: s.connectionId,
      p_gen: s.gen,
      p_kind: "present",
      p_starts_at: row.starts_at,
      p_ends_at: row.ends_at,
      p_problem: null,
    });
    expect(r.error).toBeNull();
    await Promise.all(watch.proofChecks.splice(0));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/INV-2.*event missing/);
  }, 60_000);
});
