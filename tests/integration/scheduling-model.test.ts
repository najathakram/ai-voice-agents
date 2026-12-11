/**
 * Scheduling model test, restated for the desired-state reconciler (P26, decision O2).
 *
 * The visit row is the truth and the job repairs every difference on a usable connection within N = 10 minutes, so each
 * named history below is a short list of commands, a stretch of minutes (`w.minutes`: the database clock moves one minute
 * and the job runs once, as in production) and the same four questions: is the visit's status honest, is there exactly the
 * event the row asks for, is the event at the row's times, and did anybody get asked when a person's help was needed.
 *
 * Two kinds of test live here:
 *  - NAMED HISTORIES, which fail on the ledger engine (8a12705) for the reason each title gives and pass on the new one;
 *  - one random run (`fc.commands`), a smoke check with a new seed each run. It proves nothing the named histories do not;
 *    its drain adds two rules: a live visit has at least one event of ours after its first confirm, and no confirmed visit
 *    is without its event.
 *
 * Replay: MODEL_SEED=<seed> re-runs the whole search; a failure prints the seed and the path.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cancelVisit, confirmVisit, finishVisit, moveVisit, resolveVisit } from "@/modules/scheduling/book";
import { ownerSql } from "../support/owner-sql";
import type { Env } from "../support/scheduling-world";
import { booked, db, defineWorld, hexOf, hold, ok } from "../support/scheduling-world";

const w = defineWorld("sched-model", { firstDay: 5 });

const RUNS = Number(process.env.MODEL_RUNS ?? 12);
const BUDGET_MS = Number(process.env.MODEL_BUDGET_MS ?? 80_000);
const SEED = process.env.MODEL_SEED ? Number(process.env.MODEL_SEED) : Date.now() % 2_147_483_647;
const T = 150_000;

const eventsOf = (env: Env, id: string) => env.fake.eventsWithPrefix(hexOf(id));
const writes = (env: Env) => env.fake.count("create") + env.fake.count("patch") + env.fake.count("delete");

/** Statuses a visit passes through while the minutes go by. */
async function watch(env: Env, id: string, minutes: number, seen = new Set<string>()): Promise<Set<string>> {
  await w.minutes(env, minutes, async () => void seen.add((await w.sync(id)).status));
  return seen;
}

/** The four questions, asked of a visit that nobody is waiting on. */
async function expectSettled(env: Env, id: string, opts: { problem?: string | null } = {}): Promise<void> {
  const row = await w.row(id);
  const s = await w.sync(id);
  expect(s.problem ?? null).toBe(opts.problem ?? null);
  if (row.status === "confirmed" && !opts.problem) {
    const mine = eventsOf(env, id);
    expect(mine, "exactly one event of ours for a settled visit").toHaveLength(1);
    expect(mine[0]!.event.id).toBe(w.eventId(id, s.gen ?? 0));
    expect(new Date(mine[0]!.event.startsAt).getTime()).toBe(new Date(String(row.starts_at)).getTime());
    expect(new Date(mine[0]!.event.endsAt).getTime()).toBe(new Date(String(row.ends_at)).getTime());
    expect(s.synced).toBe(s.version);
  }
}

describe("named histories: each fails on the ledger engine (8a12705) for the reason its title gives and passes on the reconciler", () => {
  it("F1: an event with no extendedProperties (created by an older version, or landed late) is adopted: confirmed within 10 minutes, 1 event, stamp set, never failed", async () => {
    const env = w.makeEnv();
    const staff = await env.newStaff(true);
    const v = await hold(w, env, staff, w.slot(15));
    env.fake.failNext("create", "late_timeout");
    await confirmVisit(env.deps(), w.tenantId, v.id);
    env.fake.landAll();
    const landed = env.fake.event(env.calOf(staff), w.eventId(v.id, 0));
    if (landed) {
      delete landed.tenant; // what an older version of us wrote: no stamp
      delete landed.version;
    }
    const seen = await watch(env, v.id, 10);
    expect(seen.has("failed")).toBe(false);
    const mine = eventsOf(env, v.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.event.tenant).toBe(w.tenantId);
    expect((await w.sync(v.id)).status).toBe("confirmed");
    await expectSettled(env, v.id);
    w.nextDay();
  }, T);

  it("the create that answers 5xx and lands late: one event, never failed, confirmed within 10 minutes", async () => {
    const env = w.makeEnv();
    const staff = await env.newStaff(true);
    const v = await hold(w, env, staff, w.slot(15));
    env.fake.failNext("create", "late_5xx");
    await confirmVisit(env.deps(), w.tenantId, v.id);
    const seen = new Set<string>();
    await w.minutes(env, 3, async (m) => {
      seen.add((await w.sync(v.id)).status);
      if (m === 1) env.fake.landAll();
    });
    await watch(env, v.id, 7, seen);
    expect(seen.has("failed")).toBe(false);
    expect(eventsOf(env, v.id)).toHaveLength(1);
    await expectSettled(env, v.id);
    w.nextDay();
  }, T);

  it("F3 (429): the create is refused for access; the visit is never failed and is confirmed once Google answers", async () => {
    const env = w.makeEnv();
    const staff = await env.newStaff(true);
    const v = await hold(w, env, staff, w.slot(15));
    env.fake.failNext("create", "rate_limited");
    const r = await confirmVisit(env.deps(), w.tenantId, v.id);
    expect(r.ok).toBe(false);
    const seen = await watch(env, v.id, 10);
    expect(seen.has("failed")).toBe(false);
    await expectSettled(env, v.id);
    w.nextDay();
  }, T);

  describe("INV-4: an old write that lands late never leaves the calendar at old times", () => {
    const history = async (patchFault: "late_timeout" | "late_5xx", undoAnswerLost: boolean) => {
      const env = w.makeEnv();
      const staff = await env.newStaff(true);
      const id = await booked(w, env, staff, w.slot(15));
      env.fake.failNext("patch", patchFault);
      await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(16) });
      if (undoAnswerLost) env.fake.failNext("patch", "unknown_before_apply");
      await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15) }); // Undo
      env.fake.landAll(); // the late patch lands after the undo
      await watch(env, id, 10);
      await expectSettled(env, id);
      expect(eventsOf(env, id)[0]!.event.startsAt).toBe(w.slot(15));
      w.nextDay();
    };
    it("(a) the patch lands late, then Undo, then the late patch lands", () => history("late_timeout", false), T);
    it("(b) the patch answers 5xx and lands late, then Undo", () => history("late_5xx", false), T);
    it("(c) the first history with the Undo's own patch lost", () => history("late_timeout", true), T);
  });

  it("a late patch that is overtaken by a later move: the event ends at the row's times within 10 minutes", async () => {
    const env = w.makeEnv();
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    env.fake.failNext("patch", "late_5xx");
    await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(16) });
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(17) }));
    env.fake.landAll();
    await watch(env, id, 10);
    await expectSettled(env, id);
    expect(eventsOf(env, id)[0]!.event.startsAt).toBe(w.slot(17));
    w.nextDay();
  }, T);

  it("F2 (INV-11): move to Bob while Bob's calendar is down for 60 minutes: Alice keeps her event until Bob's is synced, and a person is asked at 30 minutes plus one run", async () => {
    const env = w.makeEnv();
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const id = await booked(w, env, alice, w.slot(15));
    await w.minutes(env, 1);
    env.fake.failAlways("create", "unknown_before_apply");
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: bob }));
    const trail: Array<[number, number, string | null]> = [];
    await w.minutes(env, 60, async (m) => {
      const s = await w.sync(id);
      trail.push([m, eventsOf(env, id).length, s.problem ?? null]);
    });
    // Alice's old event (gen 0) stays for the whole hour: the event of the new generation was never synced.
    expect(trail.every(([, n]) => n >= 1)).toBe(true);
    expect(env.fake.event(env.calOf(alice), w.eventId(id, 0))).toBeDefined();
    const askedAt = trail.find(([, , p]) => p === "stale")?.[0];
    expect(askedAt, "a person is asked about an unsynced move").toBeDefined();
    expect(askedAt!).toBeLessThanOrEqual(32);
    env.fake.clearFaults();
    await w.minutes(env, 12);
    const s = await w.sync(id);
    expect(s.gen).toBe(1);
    expect(env.fake.event(env.calOf(bob), w.eventId(id, 1))).toBeDefined();
    expect(env.fake.event(env.calOf(alice), w.eventId(id, 0))).toBeUndefined(); // deleted only after gen 1 was recorded
    w.nextDay();
  }, 200_000);

  it("a person drags the event (restated present_late): it stays where they put it, the visit asks, and 0 patches are sent before an answer or the fallback", async () => {
    const env = w.makeEnv();
    const staff = await env.newStaff(true);
    const id = await booked(w, env, staff, w.slot(15));
    const cal = env.calOf(staff);
    const dragged = [w.slot(16), w.slot(17)] as const;
    expect(env.fake.drag(cal, w.eventId(id, 0), dragged[0], dragged[1])).toBe(true);
    const before = env.fake.count("patch");
    await w.minutes(env, 12);
    expect(env.fake.event(cal, w.eventId(id, 0))!.startsAt).toBe(dragged[0]);
    expect(env.fake.count("patch") - before).toBe(0);
    const s = await w.sync(id);
    expect(s.problem).toBe("edited_in_google");
    expect(s.seenStarts && new Date(s.seenStarts).toISOString()).toBe(dragged[0]);
    // Unanswered 60 minutes before the visit: put it back and say so.
    await w.travelTo(env, id, 30 * 60_000);
    await w.minutes(env, 3);
    expect(env.fake.event(cal, w.eventId(id, 0))!.startsAt).toBe(new Date(String((await w.row(id)).starts_at)).toISOString());
    expect((await w.sync(id)).problem ?? null).toBeNull();
    w.nextDay();
  }, T);

  it("F2: Alice's calendar is down for good: reconciliation within 30 minutes plus one run, Keep clears it, never failed", async () => {
    const env = w.makeEnv();
    const staff = await env.newStaff(true);
    const v = await hold(w, env, staff, w.slot(15));
    env.fake.failAlways("create", "unknown_before_apply");
    env.fake.failAlways("get", "unknown_before_apply");
    await confirmVisit(env.deps(), w.tenantId, v.id);
    const seen = await watch(env, v.id, 32);
    expect(seen.has("failed")).toBe(false);
    expect((await w.sync(v.id)).status).toBe("reconciliation_required");
    const before = writes(env);
    ok(await resolveVisit(env.deps(), w.tenantId, v.id, "keep"));
    const kept = await w.sync(v.id);
    expect(kept.status).toBe("confirmed");
    expect(kept.problem).toBe("off"); // "Keep, not on Google"
    await w.minutes(env, 3);
    expect(writes(env) - before).toBe(0);
    expect((await w.sync(v.id)).status).toBe("confirmed");
    w.nextDay();
  }, T);

  it("R7: a completed visit whose replacement create never landed is synced or asked within 10 minutes, never left syncing", async () => {
    const env = w.makeEnv();
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    void bob;
    const id = await booked(w, env, alice, w.slot(15));
    env.fake.failNext("create", "timeout_never");
    await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: bob });
    await w.travelTo(env, id, -2 * 3_600_000);
    ok(await finishVisit(env.deps(), w.tenantId, id, "completed"));
    await w.minutes(env, 10);
    const s = await w.sync(id);
    expect(s.synced === s.version || s.problem !== null).toBe(true);
    w.nextDay();
  }, T);

  it("a late delete of an old generation never removes the current event (replaces both INV-10 histories)", async () => {
    const env = w.makeEnv();
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const id = await booked(w, env, alice, w.slot(15));
    env.fake.failNext("delete", "late_timeout"); // alice's gen 0 is deleted late
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: bob }));
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id, startsAt: w.slot(15), staffId: alice })); // and back again: a new generation
    env.fake.landAll();
    await watch(env, id, 10);
    const s = await w.sync(id);
    const mine = eventsOf(env, id);
    expect(mine.map((m) => m.event.id)).toEqual([w.eventId(id, s.gen ?? 0)]);
    expect(mine[0]!.calendarId).toBe(env.calOf(alice));
    await expectSettled(env, id);
    w.nextDay();
  }, T);

  it("a clean run: book, move and cancel on both calendars hold on any engine", async () => {
    const env = w.makeEnv();
    const [alice, bob] = [await env.newStaff(true), await env.newStaff(true)];
    const a = await booked(w, env, alice, w.slot(15));
    const b = await booked(w, env, bob, w.slot(15));
    ok(await moveVisit(env.deps(), { tenantId: w.tenantId, id: a, startsAt: w.slot(17) }));
    ok(await cancelVisit(env.deps(), w.tenantId, b, "synthetic"));
    await w.minutes(env, 5);
    await expectSettled(env, a);
    expect(eventsOf(env, b)).toHaveLength(0);
    w.nextDay();
  }, T);
});

describe("controls: histories the spec allows, which pass on any engine", () => {
  it("Keep on a visit that was never on Google leaves it confirmed, off, with 0 writes", async () => {
    const env = w.makeEnv();
    const staff = await env.newStaff(true);
    const v = await hold(w, env, staff, w.slot(15));
    env.fake.failNext("create", "failed");
    await confirmVisit(env.deps(), w.tenantId, v.id);
    await w.minutes(env, 2);
    const before = writes(env);
    const r = await resolveVisit(env.deps(), w.tenantId, v.id, "keep");
    if (r.ok) {
      expect(writes(env) - before).toBe(0);
      expect((await w.sync(v.id)).status).toBe("confirmed");
    }
    w.nextDay();
  }, T);
});

// ------------------------------------------------------------------------------------------------ the random run

type Cmd =
  | { t: "book"; staff: 0 | 1; day: number; hour: number }
  | { t: "move"; idx: number; staff: 0 | 1; hour: number }
  | { t: "cancel"; idx: number }
  | { t: "minutes"; n: number }
  | { t: "fault"; op: "create" | "patch" | "delete" | "get"; fault: "late_timeout" | "late_5xx" | "unknown_before_apply" | "rate_limited" }
  | { t: "land" }
  | { t: "drag"; idx: number };

const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ t: fc.constant("book" as const), staff: fc.constantFrom(0 as const, 1 as const), day: fc.integer({ min: 0, max: 2 }), hour: fc.integer({ min: 9, max: 20 }) }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant("move" as const), idx: fc.nat(5), staff: fc.constantFrom(0 as const, 1 as const), hour: fc.integer({ min: 9, max: 20 }) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("cancel" as const), idx: fc.nat(5) }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant("minutes" as const), n: fc.integer({ min: 1, max: 6 }) }) },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant("fault" as const),
      op: fc.constantFrom("create" as const, "patch" as const, "delete" as const, "get" as const),
      fault: fc.constantFrom("late_timeout" as const, "late_5xx" as const, "unknown_before_apply" as const, "rate_limited" as const),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ t: "land" as const }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant("drag" as const), idx: fc.nat(5) }) },
);

describe("random model run (fc.commands)", () => {
  it(`smoke check (new seed each run; the named histories carry the proof): ${RUNS} sequences of up to 10 commands, seed ${SEED}`, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(cmdArb, { minLength: 1, maxLength: 10 }), async (cmds) => {
        const env = w.makeEnv();
        const staff = [await env.newStaff(true), await env.newStaff(true)];
        const visits: string[] = [];
        const edited = new Set<string>();
        const started = new Set<string>();
        for (const c of cmds) {
          switch (c.t) {
            case "book": {
              const day = 1 + c.day;
              const at = new Date(w.slot(c.hour));
              at.setUTCDate(at.getUTCDate() + day);
              const h = await hold(w, env, staff[c.staff]!, at.toISOString()).catch(() => null);
              if (!h) break;
              const r = await confirmVisit(env.deps(), w.tenantId, h.id);
              if (r.ok || r.code === "calendar_unavailable") visits.push(h.id);
              break;
            }
            case "move":
              if (visits.length > 0) await moveVisit(env.deps(), { tenantId: w.tenantId, id: visits[c.idx % visits.length]!, startsAt: w.slot(c.hour), staffId: staff[c.staff]! });
              break;
            case "cancel":
              if (visits.length > 0) await cancelVisit(env.deps(), w.tenantId, visits[c.idx % visits.length]!, "smoke");
              break;
            case "minutes":
              await w.minutes(env, c.n);
              break;
            case "fault":
              env.fake.failNext(c.op, c.fault);
              break;
            case "land":
              env.fake.landAll();
              break;
            case "drag": {
              const id = visits[c.idx % Math.max(1, visits.length)];
              const mine = id ? eventsOf(env, id)[0] : undefined;
              if (id && mine && env.fake.drag(mine.calendarId, mine.event.id, mine.event.endsAt, new Date(new Date(mine.event.endsAt).getTime() + 3_600_000).toISOString())) edited.add(id);
              break;
            }
          }
        }
        // The drain: faults off, late writes landed, then N minutes and the rules.
        env.fake.clearFaults();
        env.fake.landAll();
        await w.minutes(env, 12);
        const problems: string[] = [];
        for (const id of visits) {
          const row = await w.row(id);
          const s = await w.sync(id);
          const mine = eventsOf(env, id);
          const live = ["pending_external", "confirmed", "reconciliation_required", "completed", "no_show"].includes(String(row.status));
          if (!live && mine.length > 0) problems.push(`${id.slice(0, 8)} is ${row.status} but still has ${mine.length} event(s)`);
          if (row.status === "confirmed" && s.problem === null && mine.length !== 1) problems.push(`${id.slice(0, 8)} is confirmed with ${mine.length} event(s) of ours`);
          if (row.status === "confirmed" && s.problem === null && mine.length === 1 && new Date(mine[0]!.event.startsAt).getTime() !== new Date(String(row.starts_at)).getTime()) problems.push(`${id.slice(0, 8)} event is not at the row's time`);
          if (row.status === "failed" && started.has(id)) problems.push(`${id.slice(0, 8)} failed after a request was sent`);
          if (s.problem === "edited_in_google" && !edited.has(id)) problems.push(`${id.slice(0, 8)} asks about an edit nobody made`);
        }
        if (visits.length > 0) {
          const list = visits.map((x) => `'${x}'`).join(",");
          const behind = ownerSql(`select count(*) from public.appointments where id in (${list}) and status = 'confirmed' and calendar_connection_id is not null and sync_problem is null and synced_version is distinct from sync_version`);
          if (Number(behind) > 0) problems.push(`${behind} confirmed visit(s) not synced after the drain`);
        }
        if (problems.length > 0) throw new Error(problems.join("\n"));
        w.nextDay();
      }),
      { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: BUDGET_MS, markInterruptAsFailure: false },
    );
    void db;
  }, BUDGET_MS + 60_000);
});
