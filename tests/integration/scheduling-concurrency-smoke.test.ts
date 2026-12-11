/**
 * Scheduling concurrency SMOKE races (S2 step B, spec section 7, test (v)); the guards are in scheduling-concurrency.test.ts.
 * Each round runs two writers unsynchronised (CONC_ROUNDS, default 15; use 50 or more for a nightly run). It can fail a
 * broken engine but a pass proves little, and each says why it cannot be made deterministic. The assertion is the same
 * everywhere: no 40P01 or 40001 reaches any caller and no `busy` is answered.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { confirmVisit, holdVisit, moveVisit, resolveVisit, type Deps } from "@/modules/scheduling/book";
import { ageHold, newCall, newContact, newLead, noBusy, pidOf, recording, sink, waitBlockedWithin } from "../support/concurrency";
import { openOwnerSession, ownerSql } from "../support/owner-sql";
import { db, defineWorld, hold, ok } from "../support/scheduling-world";


const w = defineWorld("sched-conc-smoke", { firstDay: 5 });

const ROUNDS = Number(process.env.CONC_ROUNDS ?? 15);
const LONG = 280_000;

beforeEach(() => void (sink.length = 0));

// The owner session exists only after beforeAll, so the proxies are built before the first test.
let env: ReturnType<typeof w.makeEnv>;
let deps: Deps;
beforeEach(() => {
  env ??= w.makeEnv({ service: recording(db) });
  deps ??= env.deps(recording(w.owner.client));
});

const typeId = () => w.typeId;
/** A visit that is held, ready for confirm. */
const heldVisit = (staffId: string, startsAt: string) => hold(w, env, staffId, startsAt);

// Why these stay smoke checks: each race is one RPC against another, and a deadlock needs both to hold their first lock
// before either asks for its second. No statement boundary inside an engine function can be held from a test, so the
// interleaving is left to the scheduler. (The deterministic twins are tests (i) to (iv), (vi) and (vii).)
describe(`races (smoke checks unless marked a guard): ${ROUNDS} rounds each, no 40P01 and no busy (test v)`, () => {
  /** Runs `round` ROUNDS times; collects what went wrong per round so the failure names the round. */
  async function rounds(...args: [(i: number) => Promise<string[]>] | [number, (i: number) => Promise<string[]>]) {
    const [count, round] = args.length === 2 ? args : [ROUNDS, args[0]];
    const problems: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const found = await round(i);
      problems.push(...found.map((f) => `round ${i}: ${f}`), ...sink.splice(0).map((f) => `round ${i}: ${f}`));
    }
    expect(problems).toEqual([]);
  }

  it("smoke check (test (iv) is its deterministic twin): confirm vs hold of the same slot (P19)", async () => {
    // Today: confirm (visit -> UPDATE into range, no staff lock) deadlocks with the hold (staff -> INSERT): 40P01.
    await rounds(async () => {
      const s = await env.newStaff(false);
      const t = w.slot(15);
      const v = await heldVisit(s, t);
      const [c, h] = await Promise.all([
        confirmVisit(deps, w.tenantId, v.id),
        holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: t }),
      ]);
      return [...noBusy([c, h], "confirm/hold"), ...(c.ok ? [] : [`confirm answered ${c.code}`]), ...(!h.ok && h.code === "slot_taken" ? [] : [`the competing hold answered ${h.ok ? "ok" : h.code}`])];
    });
  }, LONG);

  it("smoke check: two visits swapping places between two people at once", async () => {
    // Today: each move's exclusion check waits on the other's old tuple: a deadlock.
    await rounds(async () => {
      const [alice, bob] = [await env.newStaff(false), await env.newStaff(false)];
      const t = w.slot(15);
      const v1 = await heldVisit(alice, t);
      const v2 = await heldVisit(bob, t);
      ok(await confirmVisit(deps, w.tenantId, v1.id));
      ok(await confirmVisit(deps, w.tenantId, v2.id));
      const results = await Promise.all([
        moveVisit(deps, { tenantId: w.tenantId, id: v1.id, startsAt: t, staffId: bob }),
        moveVisit(deps, { tenantId: w.tenantId, id: v2.id, startsAt: t, staffId: alice }),
      ]);
      return [...noBusy(results, "swap"), ...results.flatMap((r) => (!r.ok && r.code !== "slot_taken" ? [`a swap move answered ${r.code}`] : []))];
    });
  }, LONG);

  it("smoke check: a hold vs the job's sweep of a stale hold on the same person", async () => {
    // Today: the sweep locks the stale holds' calls in visit order at once while the hold locks the staff first.
    await rounds(async () => {
      const s = await env.newStaff(false);
      const stale = await heldVisit(s, w.slot(15));
      await ageHold(stale.id);
      const [h] = await Promise.all([holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15) }), env.job()]);
      return [...noBusy([h], "hold/job"), ...(h.ok ? [] : [`the hold answered ${h.code}`])];
    });
  }, LONG);

  it("smoke check: a hold of the visit's own slot vs Keep (not on Google) of a visit that needs checking", async () => {
    await rounds(async () => {
      const s = await env.newStaff(true);
      const v = await heldVisit(s, w.slot(15));
      env.fake.failAlways("create", "unknown_before_apply");
      await confirmVisit(deps, w.tenantId, v.id); // waits as pending_external
      env.fake.clearFaults();
      ownerSql(`select set_config('app.appointment_write', 'on', true); update public.appointments set status = 'reconciliation_required' where id = '${v.id}';`);
      const [kept, h] = await Promise.all([
        resolveVisit(deps, w.tenantId, v.id, "keep"),
        holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15) }),
      ]);
      // The visit still holds its slot after Keep: the hold must say slot_taken.
      return [...(kept.ok ? [] : [`Keep answered ${kept.code}`]), ...(!h.ok && h.code === "slot_taken" ? [] : [`the hold answered ${h.ok ? "ok" : h.code}`])];
    });
  }, LONG);

  it("smoke check: two holds from one call with no contact, on different people", async () => {
    // Today: the first hold's INSERT takes KEY SHARE on the call and refresh_call_booking then asks FOR UPDATE: a lock upgrade, 40P01.
    await rounds(async () => {
      const [s1, s2] = [await env.newStaff(false), await env.newStaff(false)];
      const call = await newCall(w);
      const results = await Promise.all([
        holdVisit(deps, { tenantId: w.tenantId, staffId: s1, appointmentTypeId: typeId(), startsAt: w.slot(15), sourceCallId: call }),
        holdVisit(deps, { tenantId: w.tenantId, staffId: s2, appointmentTypeId: typeId(), startsAt: w.slot(15), sourceCallId: call }),
      ]);
      return [...noBusy(results, "two holds"), ...results.flatMap((r) => (r.ok ? [] : [`a hold answered ${r.code}`]))];
    });
  }, LONG);

  it("smoke check: the sweep vs a hold from a call that already has a stale hold", async () => {
    // Today: expiry locks each stale hold's call at once, in visit order: a cycle with a hold on the same call.
    await rounds(async () => {
      const [s1, s2] = [await env.newStaff(false), await env.newStaff(false)];
      const call = await newCall(w);
      const stale = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s1, appointmentTypeId: typeId(), startsAt: w.slot(15), sourceCallId: call }));
      await ageHold(stale.id);
      const [h] = await Promise.all([holdVisit(deps, { tenantId: w.tenantId, staffId: s2, appointmentTypeId: typeId(), startsAt: w.slot(15), sourceCallId: call }), env.job()]);
      return [...noBusy([h], "hold/sweep"), ...(h.ok ? [] : [`the hold answered ${h.code}`])];
    });
  }, LONG);

  it("a CONFIRMED merged visit's move vs contact_unmerge, with a blocker holding the old contact (smoke check: the queue is ordered by hand, but the order of waiters is not controlled)", async () => {
    // Today: the move locks the lead's contact (`into`) first and writes history, which locks the old contact (`from`)
    // last; contact_unmerge locks both contacts in id order (CU:933). With `from` the smaller id, the unmerge queues on
    // `from` FIRST (the blocker holds it), then the move takes `into` and queues on `from`: when the blocker lets go the
    // unmerge takes `from` and asks for `into` while the move holds `into` and waits for `from`: a cycle, 40P01.
    // Why this stays a smoke check: whether the move queues on the blocker, on `into` or behind the unmerge depends on where
    // each caller is when the blocker lets go, which the database does not report reliably (the review saw 3 of 10 rounds
    // fail, the second queue check failed here); a pass proves little.
    // The visit is confirmed (no calendar, so it confirms at once): only a confirmed visit's move writes history.
    const probe = openOwnerSession();
    try {
      await rounds(Math.min(ROUNDS, 10), async () => {
        const pair = [await newContact(w), await newContact(w)].sort();
        const [from, into] = [pair[0]!, pair[1]!];
        const lead = await newLead(w, from);
        const s = await env.newStaff(false);
        const held = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15), contactId: from, leadId: lead }));
        const v = ok(await confirmVisit(deps, w.tenantId, held.id));
        expect(v.status).toBe("confirmed");
        expect((await w.owner.client.rpc("contact_merge", { p_tenant_id: w.tenantId, p_from_id: from, p_into_id: into })).error).toBeNull();
        const blocker = openOwnerSession();
        try {
          await blocker.send(`begin; select 1 from public.contacts where id = '${from}' for update;`);
          const blockerPid = await pidOf(blocker);
          const unmerging = Promise.resolve(w.owner.client.rpc("contact_unmerge", { p_tenant_id: w.tenantId, p_from_id: from }));
          await waitBlockedWithin(probe, blockerPid, 1, 1500); // the unmerge is queued first (best effort)
          const moving = moveVisit(deps, { tenantId: w.tenantId, id: held.id, startsAt: w.slot(17) });
          await waitBlockedWithin(probe, blockerPid, 2, 1000); // then the move (best effort: it may wait on `into` or the unmerge instead)
          await blocker.send("rollback;");
          const [m, u] = await Promise.all([moving, unmerging]);
          return [...noBusy([m], "move"), ...(m.ok || m.code === "changed" ? [] : [`the move answered ${m.code}`]), ...(u.error ? [`contact_unmerge failed: ${u.error.code}`] : [])];
        } finally {
          blocker.close();
        }
      });
    } finally {
      probe.close();
    }
  }, LONG);
});

