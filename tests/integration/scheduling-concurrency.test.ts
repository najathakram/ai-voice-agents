/**
 * Scheduling concurrency GUARDS (S2 step B, spec section 7; restated for P26). A guard is deterministic: a psql session HOLDS
 * a lock until `pg_blocking_pids` shows the callers queued behind it, so the order of lock requests is fixed and no wall
 * clock decides anything. Every test asserts `waitBlocked`. Tests (i) the record function, (ii) a move, (iv) a confirm
 * with and without a calendar, (vi) a lead merged between a move's read and its lock, (vii) contact_unmerge against
 * the hold sweep, and (xi) contact_merge against it. The unsynchronised races (the smoke checks) are in scheduling-concurrency-smoke.test.ts.
 *
 * Test (iii) of the ledger design (a claim does not modify `appointments`) is dropped: there is no claim any more.
 * Each guard fails on the engine of fix/s2 (8a12705) according to the spec's findings (section 7, "Breaks of R8 today").
 */
import { beforeEach, describe, expect, it } from "vitest";
import { confirmVisit, holdVisit, moveVisit, type Deps } from "@/modules/scheduling/book";
import { ageHold, iso, lockStaff, newCall, newContact, newLead, pidOf, recording, sink, waitBlocked, waitLockWaiters } from "../support/concurrency";
import { openOwnerSession, ownerSqlFast } from "../support/owner-sql";
import { db, defineWorld, hold, ok } from "../support/scheduling-world";


const w = defineWorld("sched-conc", { firstDay: 5 });

const ROUNDS = Number(process.env.CONC_ROUNDS ?? 15);
const LONG = 280_000;
const STRESS = { timeout: LONG, repeats: Number(process.env.STRESS ?? 1) - 1 };
let runs = 0;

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

describe("exclusion waits under R8: a writer into a range holds that range's staff lock first (tests i to iv)", () => {
  it("(i) the record function waits for the staff lock; an overlapping insert is refused at once (23P01), then the record finishes with no 40P01", async () => {
    // The record function is the one place a waiting booking becomes confirmed. It locks the people involved before the
    // visit (lock_visit_ordered), so with the person's staff lock held it queues instead of deadlocking with a writer
    // that holds the staff lock and wants the visit. (The ledger's begin_external had this shape before P26.)
    const s = await env.newStaff(true);
    const v = await heldVisit(s, w.slot(15));
    env.fake.failAlways("create", "unknown_before_apply");
    await confirmVisit(deps, w.tenantId, v.id); // the calendar does not answer: the visit waits as pending_external
    env.fake.clearFaults();
    const waiting = await w.sync(v.id);
    expect(waiting.status).toBe("pending_external");
    const row = await w.row(v.id);
    const a = openOwnerSession();
    const probe = openOwnerSession();
    try {
      await lockStaff(w, a, s);
      // A builder runs its request each time it is awaited: turn it into one promise first.
      const recorded = Promise.resolve(
        db.rpc("calendar_sync_record_service", {
          p_tenant_id: w.tenantId,
          p_id: v.id,
          p_version: waiting.version,
          p_connection_id: waiting.connectionId,
          p_gen: waiting.gen,
          p_kind: "present",
          p_starts_at: row.starts_at,
          p_ends_at: row.ends_at,
        }),
      );
      // Proof of the wait: the database shows the call queued behind A's staff lock (not a time limit).
      expect(await waitBlocked(probe, await pidOf(a), 1, 3000)).toBe(true);
      const x1 = iso(Date.parse(w.slot(15)) + 10 * 60_000);
      const x2 = iso(Date.parse(w.slot(15)) + 70 * 60_000);
      const insert = await a.send(
        `insert into public.appointments (tenant_id, staff_id, appointment_type_id, starts_at, ends_at, block_start, block_end, status, hold_expires_at, created_by_kind)
         values ('${w.tenantId}', '${s}', '${typeId()}', '${x1}', '${x2}', '${x1}', '${x2}', 'held', now() + interval '1 hour', 'user');`,
        4000,
      );
      expect(insert.error ?? "").toMatch(/23P01/);
      expect(insert.ms).toBeLessThan(800);
      await a.send("rollback;");
      const done = await recorded;
      expect(done.error).toBeNull();
      expect(done.data).toMatchObject({ recorded: true, status: "confirmed" });
    } finally {
      a.close();
      probe.close();
    }
    expect(sink).toEqual([]);
  }, 60_000);

  it("(ii) with Alice's staff locked, a move from Alice to Bob waits", async () => {
    // Today: a move locks only the target person, so it does not wait for Alice.
    const [alice, bob] = [await env.newStaff(false), await env.newStaff(false)];
    const v = await heldVisit(alice, w.slot(15));
    ok(await confirmVisit(deps, w.tenantId, v.id));
    const a = openOwnerSession();
    const probe = openOwnerSession();
    try {
      await lockStaff(w, a, alice);
      const moving = moveVisit(deps, { tenantId: w.tenantId, id: v.id, startsAt: w.slot(17), staffId: bob });
      expect(await waitBlocked(probe, await pidOf(a), 1, 3000)).toBe(true); // the database shows the move queued behind Alice's lock
      await a.send("rollback;");
      expect(ok(await moving).staffId).toBe(bob);
    } finally {
      a.close();
      probe.close();
    }
    expect(sink).toEqual([]);
  }, 60_000);

  for (const calendar of [false, true]) {
    it(`(iv) confirm ${calendar ? "with" : "without"} a calendar waits on a held staff lock`, async () => {
      // Today: confirm UPDATEs the visit into range without the staff lock (P19).
      const s = await env.newStaff(calendar);
      const v = await heldVisit(s, w.slot(15));
      const a = openOwnerSession();
      const probe = openOwnerSession();
      try {
        await lockStaff(w, a, s);
        const confirming = confirmVisit(deps, w.tenantId, v.id);
        expect(await waitBlocked(probe, await pidOf(a), 1, 3000)).toBe(true); // the database shows the confirm queued behind the staff lock
        await a.send("rollback;");
        expect((await confirming).ok).toBe(true);
      } finally {
        a.close();
        probe.close();
      }
      expect(sink).toEqual([]);
    }, 60_000);
  }
});


describe("(vi) the lead of a visit is merged between a move's unlocked read and its lock", () => {
  it("while the move waits for the new contact, the old contact is free to lock (a rolled-back attempt leaves no lock behind)", async () => {
    // Today: lock_lead (C:222-262) keeps the old contact locked while it locks the new one, and M:639 ignores a null lock_lead.
    // Three sessions: S2 holds the NEW contact b; S1 holds the OLD contact a and moves the lead to b; the move waits for a.
    // When S1 commits the move gets a, finds the lead on b, and asks for b (held by S2). A third session must now be able
    // to lock a within one second when b sorts before a: a correct engine rolled its attempt back and holds nothing yet
    // (when a sorts first the second attempt takes a, then b, and waits holding a: id order, no cycle). Then S2 lets go.
    const problems: string[] = [];
    const probe = openOwnerSession();
    try {
      for (let i = 0; i < Math.min(ROUNDS, 10); i += 1) {
        // Contact ids are random and the order of a and b decides which half of the rule below a round checks: alternate it.
        const pair = [await newContact(w), await newContact(w)].sort();
        const [a, b] = i % 2 === 0 ? [pair[1]!, pair[0]!] : [pair[0]!, pair[1]!];
        const lead = await newLead(w, a);
        const s = await env.newStaff(false);
        const v = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15), contactId: a, leadId: lead }));
        const [s1, s2, s3] = [openOwnerSession(), openOwnerSession(), openOwnerSession()];
        try {
          // FOR NO KEY UPDATE: S1's update of the lead takes KEY SHARE on b through the foreign key, which FOR UPDATE would block;
          // the move's own FOR UPDATE still waits for it.
          await s2.send(`begin; select 1 from public.contacts where id = '${b}' for no key update;`);
          await s1.send(`begin; select 1 from public.contacts where id = '${a}' for update; update public.leads set contact_id = '${b}' where id = '${lead}';`);
          const moving = moveVisit(deps, { tenantId: w.tenantId, id: v.id, startsAt: w.slot(17) });
          expect(await waitBlocked(probe, await pidOf(s1), 1, 3000)).toBe(true); // the move waits for a
          await s1.send("commit;");
          expect(await waitBlocked(probe, await pidOf(s2), 1, 3000)).toBe(true); // the move now waits for b
          const got = await s3.send(`begin; set local lock_timeout = '1s'; select 1 from public.contacts where id = '${a}' for update; rollback;`, 10_000);
          // P19: the visit's own contact (a) is locked for every status, with the job's contact (b) in id order. So a is held
          // while the move waits for b exactly when a sorts first; when b sorts first the move waits for b with nothing held.
          if ((got.error !== null) !== (a < b)) problems.push(`round ${i}: the old contact was ${got.error ? "held" : "free"} while the move waited for the new one, a ${a < b ? "<" : ">"} b (${got.error?.slice(0, 80).replace(/\s+/g, " ") ?? "no error"})`);
          await s2.send("rollback;");
          const m = await moving;
          if (!m.ok && m.code !== "changed") problems.push(`round ${i}: the move answered ${m.code}`);
        } finally {
          for (const x of [s1, s2, s3]) x.close();
        }
        problems.push(...sink.splice(0).map((f) => `round ${i}: ${f}`));
      }
    } finally {
      probe.close();
    }
    expect(problems).toEqual([]);
  }, LONG);
});

describe(`(vii) ${Math.min(ROUNDS, 10)} rounds of contact_unmerge of a contact with two calls, each the source of a stale hold, against the hold sweep`, () => {
  it("no 40P01 (a blocker holds both calls until the unmerge and the sweep both wait on them)", async () => {
    // Before P19 contact_unmerge locked the calls in the order its UPDATE scanned them while the sweep locked them in
    // visit-id order: a cycle when the two orders differed. Both now lock the calls lowest call id first. The test can
    // fail an engine that still orders them differently: the blocker holds both calls, the unmerge is started alone and
    // the database must show it queued; then the sweep is started and the database must show BOTH queued; when the
    // blocker lets go each takes a call and asks for the other if the orders differ (40P01). Set-up rules (review 2): a
    // hold on a person expires that person's stale holds first, so BOTH holds are made before EITHER is aged. A sweep in
    // visit order can only be caught when the visits' id order differs from their calls' id order. Both ids are random (by
    // chance no round of ten differed about once in 1,024 runs, Q118), so every round sets it: lower visit, higher call.
    const problems: string[] = [];
    const probe = openOwnerSession();
    try {
      let flipped = 0;
      for (let round = 0; round < Math.min(ROUNDS, 10); round += 1) {
        const [from, into] = [await newContact(w), await newContact(w)];
        const s = await env.newStaff(false);
        const [c1, c2] = [await newCall(w, from), await newCall(w, from)];
        const h1 = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15), sourceCallId: c1 }));
        const h2 = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(17), sourceCallId: c2 }));
        for (const id of [h1.id, h2.id]) await ageHold(id);
        const [lowVisit, highVisit] = [h1.id, h2.id].sort();
        const [lowCall, highCall] = [c1, c2].sort();
        await ownerSqlFast(`select set_config('app.appointment_write', 'on', true);
          update public.appointments set source_call_id = case id when '${lowVisit}' then '${highCall}'::uuid else '${lowCall}'::uuid end
          where id in ('${lowVisit}', '${highVisit}');`);
        if ((await w.row(lowVisit!)).source_call_id === highCall) flipped += 1; // read back: the rows the sweep will see
        expect((await w.owner.client.rpc("contact_merge", { p_tenant_id: w.tenantId, p_from_id: from, p_into_id: into })).error).toBeNull();
        const blocker = openOwnerSession();
        try {
          await blocker.send(`begin; select 1 from public.calls where id in ('${c1}', '${c2}') order by id for update;`);
          const blockerPid = await pidOf(blocker);
          const unmerging = Promise.resolve(w.owner.client.rpc("contact_unmerge", { p_tenant_id: w.tenantId, p_from_id: from }));
          expect(await waitBlocked(probe, blockerPid, 1, 3000)).toBe(true);
          const sweeping = env.job();
          expect(await waitLockWaiters(probe, ["contact_unmerge", "appointments_expire_holds_service"], 2, 5000)).toBe(true);
          await blocker.send("rollback;");
          const [u, swept] = await Promise.all([unmerging, sweeping]);
          if (u.error) problems.push(`round ${round}: contact_unmerge failed with ${u.error.code}`);
          if (swept.expiredHolds < 2) problems.push(`round ${round}: the sweep expired ${swept.expiredHolds} hold(s), the set-up needs two`);
        } finally {
          blocker.close();
        }
        problems.push(...sink.splice(0).map((f) => `round ${round}: ${f}`));
      }
      // The test is only able to fail if the visits' order differs from the calls' order.
      expect(flipped).toBe(Math.min(ROUNDS, 10));
    } finally {
      probe.close();
    }
    expect(problems).toEqual([]);
  }, LONG);
});

describe(`(xi) ${Math.min(ROUNDS, 10)} rounds of contact_merge of a contact with two calls, each the source of a stale hold, against the hold sweep`, () => {
  it("no 40P01 (the merge reads the calls with a full-table scan and still locks them lowest id first)", STRESS, async () => {
    // The twin of (vii) with contact_merge. Before Q34 the merge locked the calls in the order its UPDATE scanned them while
    // the sweep locks them in id order: a cycle when the two orders differed. The merge runs as the signed-in owner (so
    // auth.uid() and has_role pass) with index scans off: a plan that reads in id order could never show the cycle.
    const problems: string[] = [];
    const probe = openOwnerSession();
    try {
      let flipped = 0;
      const rewrites: number[] = [];
      for (let round = 0; round < Math.min(ROUNDS, 10); round += 1) {
        const [from, into] = [await newContact(w), await newContact(w)];
        const s = await env.newStaff(false);
        const [c1, c2] = [await newCall(w, from), await newCall(w, from)];
        const h1 = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15), sourceCallId: c1 }));
        const h2 = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(17), sourceCallId: c2 }));
        for (const id of [h1.id, h2.id]) await ageHold(id);
        // The deadlock needs the merge's scan order (physical, by ctid) to differ from the sweep's lock order (lowest id first).
        // Where the rows sit is chance (the holds rewrote both), and in some runs no round of ten was in the needed order
        // (Q118). So rewrite them, higher id first, until the table holds them that way, and read it back.
        const [lowCall, highCall] = [c1, c2].sort();
        const first = async () => (await probe.send(`select id from public.calls where id in ('${c1}', '${c2}') order by ctid limit 1;`)).text.trim();
        rewrites.push(0);
        for (let writes = 0; writes < 50 && (await first()) !== highCall; writes += 1) {
          rewrites[round]! += 1;
          await ownerSqlFast(`update public.calls set caller_e164 = caller_e164 where id = '${highCall}';
            update public.calls set caller_e164 = caller_e164 where id = '${lowCall}';`);
        }
        if ((await first()) === highCall) flipped += 1;
        const blocker = openOwnerSession();
        const merger = openOwnerSession();
        try {
          await blocker.send(`begin; select 1 from public.calls where id in ('${c1}', '${c2}') order by id for update;`);
          const blockerPid = await pidOf(blocker);
          await merger.send(
            `begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${w.owner.userId}","role":"authenticated"}', true); set local enable_indexscan = off; set local enable_bitmapscan = off;`,
          );
          merger.fire(`select public.contact_merge('${w.tenantId}', '${from}', '${into}');`);
          expect(await waitBlocked(probe, blockerPid, 1, 3000)).toBe(true);
          const sweeping = env.job();
          expect(await waitLockWaiters(probe, ["contact_merge", "appointments_expire_holds_service"], 2, 5000)).toBe(true);
          await blocker.send("rollback;");
          const [merged, swept] = await Promise.all([merger.send("commit;", 30_000), sweeping]);
          if (merged.error || !/\bt\b/.test(merged.text)) problems.push(`round ${round}: contact_merge failed: ${merged.error?.slice(0, 120).replace(/\s+/g, " ") ?? merged.text}`);
          if (swept.expiredHolds < 2) problems.push(`round ${round}: the sweep expired ${swept.expiredHolds} hold(s), the set-up needs two`);
        } finally {
          blocker.close();
          merger.close();
        }
        problems.push(...sink.splice(0).map((f) => `round ${round}: ${f}`));
      }
      console.log(`Q118RUN xi ${++runs} flipped=${flipped} rewrites=${rewrites.join(",")}`);
      // The test is only able to fail if the calls' physical order differs from their id order.
      expect(flipped).toBe(Math.min(ROUNDS, 10));
    } finally {
      probe.close();
    }
    expect(problems).toEqual([]);
  });
});

/** A visit on `staffId` for `contactId` that waits on Google (pending_external) and has waited 40 minutes. */
async function waitingVisit(staffId: string, contactId: string, startsAt: string) {
  const v = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId, appointmentTypeId: typeId(), startsAt, contactId }));
  env.fake.failAlways("create", "unknown_before_apply");
  await confirmVisit(deps, w.tenantId, v.id); // the calendar does not answer
  env.fake.clearFaults();
  expect((await w.row(v.id)).status).toBe("pending_external");
  await ownerSqlFast(`select set_config('app.appointment_write', 'on', true);
    update public.appointments set sync_dirty_since = now() - interval '40 minutes' where id = '${v.id}';`);
  return v.id;
}

/**
 * A stands in for a confirm, move or hold: it holds `contactId` (customer first) and, once the writer has either queued
 * behind it or finished, runs `then` in the same transaction. Returns what A's statement answered and the writer's answer.
 */
async function writerAgainstCustomer(writer: "flag job" | "disconnect", staffId: string, contactId: string, then: string) {
  const a = openOwnerSession();
  const probe = openOwnerSession();
  try {
    await a.send(`begin; select 1 from public.contacts where id = '${contactId}' for update;`);
    const running = Promise.resolve(
      writer === "flag job"
        ? env.service.rpc("appointments_flag_stale_service")
        : env.service.rpc("calendar_connection_set_status_service", { p_tenant_id: w.tenantId, p_connection_id: env.connIds.get(staffId)!, p_status: "revoked", p_error_code: null }),
    );
    // A writer that waits for the customer is queued behind A; one that never asks for the customer has finished.
    let finished = false;
    void running.then(() => (finished = true));
    const pid = await pidOf(a);
    for (let polls = 0; polls < 60 && !finished && !(await waitBlocked(probe, pid, 1, 50)); polls += 1);
    const got = await a.send(then, 15_000);
    await a.send("rollback;");
    return { got, done: await running };
  } finally {
    a.close();
    probe.close();
  }
}

describe("(viii) the Google sync writers lock the customer before the visit (Q33)", () => {
  // A visit waiting on Google (pending_external) was updated twice by each writer: the state change, then the sync problem.
  // The second update of a row this transaction already wrote takes a KEY SHARE lock on the customer (L-069). A confirm, move
  // or hold takes the customer first and the visit second; a writer that held the visit first deadlocked with it (40P01).
  for (const writer of ["flag job", "disconnect"] as const) {
    it(`the ${writer} and a session holding the customer finish with no 40P01`, async () => {
      const s = await env.newStaff(true);
      const c = await newContact(w);
      const v = await waitingVisit(s, c, w.slot(15));
      const { got, done } = await writerAgainstCustomer(writer, s, c, `select 1 from public.appointments where id = '${v}' for update;`);
      expect(got.error).toBeNull(); // a writer that already holds the visit makes this a deadlock (or a hang)
      expect(done.error).toBeNull();
      expect(sink).toEqual([]);
      expect((await w.row(v)).status).toBe("reconciliation_required");
    }, 60_000);
  }
});

describe("(ix) the Google sync writers wait for no customer while they hold a person or another visit (Q33)", () => {
  // Two waiting visits of one person, for two customers. A holds the customer of the higher-id visit and then holds a visit
  // for it (customer, then the person). A writer that held the person (or the first visit) while it waited for that
  // customer deadlocked with the hold.
  for (const writer of ["flag job", "disconnect"] as const) {
    it(`the ${writer} and a hold for a customer it has not reached finish with no 40P01`, async () => {
      const s = await env.newStaff(true);
      const [c1, c2] = [await newContact(w), await newContact(w)];
      const [v1, v2] = [await waitingVisit(s, c1, w.slot(15)), await waitingVisit(s, c2, w.slot(17))];
      const contactId = v1 > v2 ? c1 : c2;
      const { got, done } = await writerAgainstCustomer(
        writer,
        s,
        contactId,
        `select public.appointment_hold_service('${w.tenantId}', '${s}', '${typeId()}', '${w.slot(19)}', '${contactId}');`,
      );
      expect(got.error).toBeNull();
      expect(done.error).toBeNull();
      expect(sink).toEqual([]);
      for (const id of [v1, v2]) expect((await w.row(id)).status).toBe("reconciliation_required");
    }, 60_000);
  }
});

describe("(x) a confirmed visit that is edited in Google, within 60 minutes, on a dead connection (Q33)", () => {
  // The dead-connection flagging must not write a visit whose problem it leaves alone: the put-back loop of the same job
  // then writes it a second time, which takes a late KEY SHARE lock on the customer (L-069), after the visit.
  it("the flag job and a session holding the customer finish with no 40P01", async () => {
    const s = await env.newStaff(true);
    const c = await newContact(w);
    const v = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15), contactId: c }));
    ok(await confirmVisit(deps, w.tenantId, v.id));
    await ownerSqlFast(`select set_config('app.appointment_write', 'on', true);
      update public.appointments set starts_at = now() + interval '30 minutes', ends_at = now() + interval '90 minutes',
        block_start = now() + interval '30 minutes', block_end = now() + interval '90 minutes',
        sync_problem = 'edited_in_google', sync_problem_at = now() where id = '${v.id}';`);
    await env.disconnect(s);
    const { got, done } = await writerAgainstCustomer("flag job", s, c, `select 1 from public.appointments where id = '${v.id}' for update;`);
    expect(got.error).toBeNull();
    expect(done.error).toBeNull();
    expect(sink).toEqual([]);
    expect((await w.row(v.id)).sync_problem).toBeNull(); // put back
  }, 60_000);
});
