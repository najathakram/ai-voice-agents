/**
 * Scheduling concurrency tests (S2 step B, spec S2-spec.md section 7). A GUARD is deterministic: a psql session HOLDS a
 * lock until `pg_blocking_pids` shows the callers queued behind it, so the order of lock requests is fixed and does not
 * depend on luck: tests (i) to (iv), (vi), (vii) and the merged-move race. A test named "smoke check" runs a fixed number
 * of unsynchronised rounds (CONC_ROUNDS, default 15; use 50 or more for a nightly run); it can fail a broken engine but a pass proves little, and each says
 * why it cannot be made deterministic. The assertion is the same everywhere: no 40P01 or 40001 reaches any caller and no
 * `busy` is answered except as claim-busy (the engine's `not_claimed`) or for a release under R6.
 *
 * Each test fails on the engine of fix/s2 (39c5146) according to the spec's findings (section 7, "Breaks of R8 today");
 * nothing here could be run against a database on the machine that wrote it, so each comment names why it should fail.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";
import { cancelVisit, claimVisit, confirmVisit, holdVisit, moveVisit, releaseEvent, releaseVisit, type Deps, type VisitResult } from "@/modules/scheduling/book";
import { openOwnerSession, ownerSqlFast, type OwnerSession } from "../support/owner-sql";
import { booked, db, defineWorld, hold, ok, sleep } from "../support/scheduling-world";

const w = defineWorld("sched-conc", { firstDay: 5 });

const ROUNDS = Number(process.env.CONC_ROUNDS ?? 15);
const LONG = 280_000;

/** Everything the engine's callers must never see: a deadlock, a serialization failure, `busy` from a function that may not say it. */
const sink: string[] = [];
beforeEach(() => void (sink.length = 0));

function recording(client: SupabaseClient): SupabaseClient {
  return new Proxy(client, {
    get(target, prop) {
      if (prop !== "rpc") {
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      }
      return async (name: string, args?: object) => {
        const res = await target.rpc(name, args as object);
        const code = res.error?.code;
        if (code === "40P01" || code === "40001") sink.push(`${name}: ${code}`);
        const data = res.data as { error?: unknown } | null;
        if (data && typeof data === "object" && data.error === "busy" && name !== "calendar_event_release") sink.push(`${name}: answered busy`);
        return res;
      };
    },
  });
}

// The owner session exists only after beforeAll, so the proxies are built before the first test.
let env: ReturnType<typeof w.makeEnv>;
let deps: Deps;
beforeEach(() => {
  env ??= w.makeEnv({ service: recording(db) });
  deps ??= env.deps(recording(w.owner.client));
});

const noBusy = (results: VisitResult[], label: string): string[] => results.flatMap((r) => (!r.ok && r.code === "busy" ? [`${label}: busy`] : []));
/** The backend pid of a held session (to ask `pg_blocking_pids` who waits for it). */
async function pidOf(session: OwnerSession): Promise<number> {
  const r = await session.send("select pg_backend_pid();");
  return Number(/(\d+)/.exec(r.text)?.[1] ?? 0);
}
/** Waits (up to `timeoutMs`) until `count` backends wait for a lock that `blockerPid` holds. Returns whether they do. */
async function waitBlocked(probe: OwnerSession, blockerPid: number, count: number, timeoutMs = 1500): Promise<boolean> {
  for (let waited = 0; waited < timeoutMs; waited += 50) {
    const r = await probe.send(`select count(*) from pg_stat_activity where ${blockerPid} = any(pg_blocking_pids(pid));`);
    if (Number(/(\d+)/.exec(r.text)?.[1] ?? 0) >= count) return true;
    await sleep(50);
  }
  return false;
}
const typeId = () => w.typeId;
const iso = (n: number) => new Date(n).toISOString();

async function lockStaff(session: OwnerSession, staffId: string) {
  const r = await session.send(`begin; select private.lock_staff('${w.tenantId}', '${staffId}');`);
  expect(r.error).toBeNull();
}

/** A visit that is held with a ledger-free calendar, ready for confirm. */
const heldVisit = (staffId: string, startsAt: string) => hold(w, env, staffId, startsAt);

async function ageHold(id: string) {
  await ownerSqlFast(`select set_config('app.appointment_write', 'on', true);
    update public.appointments set hold_expires_at = now() - interval '1 minute' where id = '${id}';`);
}

let phone = 0;
async function newContact(): Promise<string> {
  phone += 1;
  const r = await w.owner.client.rpc("contact_save", {
    p_tenant_id: w.tenantId,
    p_contact_id: null,
    p_name: `Model Person ${phone}`,
    p_phone_e164: `+1555018${String(phone).padStart(4, "0")}`,
    p_email: null,
    p_address: null,
  });
  expect(r.error).toBeNull();
  return r.data as string;
}
async function newLead(contactId: string): Promise<string> {
  const r = await w.owner.client.rpc("lead_create", { p_tenant_id: w.tenantId, p_contact_id: contactId, p_scope: "synthetic scope" });
  expect(r.error).toBeNull();
  return r.data as string;
}
async function newCall(contactId: string | null = null): Promise<string> {
  const r = await db
    .from("calls")
    .insert({ tenant_id: w.tenantId, agent_id: w.tenant.agentId, provider_conversation_id: `conc-${randomUUID()}`, caller_e164: "+15550170999", ...(contactId ? { contact_id: contactId } : {}) })
    .select("id")
    .single();
  expect(r.error).toBeNull();
  return (r.data as { id: string }).id;
}

describe("exclusion waits under R8: a writer into a range holds that range's staff lock first (tests i to iv)", () => {
  it("(i) begin_external waits for the staff lock; an overlapping insert is refused at once (23P01), then begin_external finishes with no 40P01", async () => {
    // Today: begin_external UPDATEs the visit into range without the staff lock, A's insert then waits on that tuple and
    // begin_external waits on A's lock: a deadlock, 40P01 after 1 s.
    const s = await env.newStaff(true);
    const v = await heldVisit(s, w.slot(15));
    const first = await w.owner.client.rpc("appointment_confirm", { p_tenant_id: w.tenantId, p_id: v.id });
    expect(first.data).toMatchObject({ needs_external: true });
    const token = await claimVisit(db, w.tenantId, v.id);
    expect(token).toBeTruthy();
    const a = openOwnerSession();
    const probe = openOwnerSession();
    try {
      await lockStaff(a, s);
      // A builder runs its request each time it is awaited: turn it into one promise first.
      const begun = Promise.resolve(db.rpc("appointment_begin_external_service", { p_tenant_id: w.tenantId, p_id: v.id, p_token: token }));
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
      const done = await begun;
      expect(done.error).toBeNull();
      expect((done.data as { error?: string } | null)?.error).toBeUndefined();
    } finally {
      a.close();
      probe.close();
      await releaseVisit(db, w.tenantId, v.id, token!);
    }
  }, 60_000);

  it("(ii) with Alice's staff locked, a move from Alice to Bob waits", async () => {
    // Today: a move locks only the target person, so it does not wait for Alice.
    const [alice, bob] = [await env.newStaff(false), await env.newStaff(false)];
    const v = await heldVisit(alice, w.slot(15));
    ok(await confirmVisit(deps, w.tenantId, v.id));
    const a = openOwnerSession();
    const probe = openOwnerSession();
    try {
      await lockStaff(a, alice);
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

  it("(iii) a claim does not modify `appointments`", async () => {
    // Today: the claim is `settle_token` and `settle_until` on the visit row, so every claim is a visit UPDATE.
    const s = await env.newStaff(false);
    const v = await heldVisit(s, w.slot(15));
    const read = async () => (await db.from("appointments").select("*").eq("id", v.id).single()).data as Record<string, unknown>;
    const before = await read();
    await sleep(20);
    const token = await claimVisit(db, w.tenantId, v.id);
    expect(token).toBeTruthy();
    const after = await read();
    expect(after.updated_at).toBe(before.updated_at);
    expect(after.settle_token ?? null).toBeNull();
    await releaseVisit(db, w.tenantId, v.id, token!);
    expect((await read()).updated_at).toBe(before.updated_at);
  }, 60_000);

  for (const calendar of [false, true]) {
    it(`(iv) confirm ${calendar ? "with" : "without"} a calendar waits on a held staff lock`, async () => {
      // Today: confirm UPDATEs the visit into range without the staff lock (P19).
      const s = await env.newStaff(calendar);
      const v = await heldVisit(s, w.slot(15));
      const a = openOwnerSession();
      const probe = openOwnerSession();
      try {
        await lockStaff(a, s);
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

  it("smoke check: a hold of the released visit's own slot vs a release of a row that needs a person", async () => {
    await rounds(async () => {
      const s = await env.newStaff(true);
      const id = await booked(w, env, s, w.slot(15));
      const row = await w.current(id);
      await ownerSqlFast(`select set_config('app.appointment_write', 'on', true);
        update public.calendar_events set needs_person = true where id = '${row.id}';`);
      const [released, h] = await Promise.all([
        releaseEvent(deps, w.tenantId, row.id),
        holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15) }),
      ]);
      // The visit still holds its slot after the release (only its calendar row is let go): the hold must say slot_taken.
      return [...(released.ok ? [] : [`the release answered ${released.code}`]), ...(!h.ok && h.code === "slot_taken" ? [] : [`the hold answered ${h.ok ? "ok" : h.code}`])];
    });
  }, LONG);

  it("smoke check: two holds from one call with no contact, on different people", async () => {
    // Today: the first hold's INSERT takes KEY SHARE on the call and refresh_call_booking then asks FOR UPDATE: a lock upgrade, 40P01.
    await rounds(async () => {
      const [s1, s2] = [await env.newStaff(false), await env.newStaff(false)];
      const call = await newCall();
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
      const call = await newCall();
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
        const pair = [await newContact(), await newContact()].sort();
        const [from, into] = [pair[0]!, pair[1]!];
        const lead = await newLead(from);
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
          await waitBlocked(probe, blockerPid, 1, 3000); // the unmerge is queued first (best effort)
          const moving = moveVisit(deps, { tenantId: w.tenantId, id: held.id, startsAt: w.slot(17) });
          await waitBlocked(probe, blockerPid, 2, 3000); // then the move (best effort: it may wait on `into` or the unmerge instead)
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

describe("(vi) the lead of a visit is merged between a move's unlocked read and its lock", () => {
  it("while the move waits for the new contact, the old contact is free to lock (a rolled-back attempt leaves no lock behind)", async () => {
    // Today: lock_lead (C:222-262) keeps the old contact locked while it locks the new one, and M:639 ignores a null lock_lead.
    // Three sessions: S2 holds the NEW contact b; S1 holds the OLD contact a and moves the lead to b; the move waits for a.
    // When S1 commits the move gets a, finds the lead on b, and asks for b (held by S2). A third session must now be able
    // to lock a within one second: a correct engine rolled its attempt back and holds nothing. Then S2 lets go.
    const problems: string[] = [];
    const probe = openOwnerSession();
    try {
      for (let i = 0; i < Math.min(ROUNDS, 10); i += 1) {
        const [a, b] = [await newContact(), await newContact()];
        const lead = await newLead(a);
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
          if (got.error) problems.push(`round ${i}: the old contact could not be locked while the move waited for the new one (${got.error.slice(0, 80).replace(/\s+/g, " ")})`);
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
    // Today: contact_unmerge locks the calls in the order its UPDATE scans them (C:967) while the sweep locks them in
    // visit-id order (M:726): a cycle when the two orders differ. Set-up rules (review 2): a hold on a person expires that
    // person's stale holds first (M:844), so BOTH holds are made before EITHER is aged. The order the unmerge scans in is
    // not assumed: the blocker holds both calls, the unmerge is started alone, and the database says which call it
    // queued on (the tuple lock it holds). Only then is the sweep started, and only if its first call (the one of the
    // visit with the smaller id) is the OTHER call; otherwise the round is set up again with new calls.
    // Both callers are then queued on different calls; when the blocker lets go each takes its call and asks for the other.
    const problems: string[] = [];
    const probe = openOwnerSession();
    const idPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
    try {
      let done = 0;
      for (let attempt = 0; done < Math.min(ROUNDS, 10) && attempt < 40; attempt += 1) {
        const [from, into] = [await newContact(), await newContact()];
        const s = await env.newStaff(false);
        const [c1, c2] = [await newCall(from), await newCall(from)];
        const h1 = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(15), sourceCallId: c1 }));
        const h2 = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: typeId(), startsAt: w.slot(17), sourceCallId: c2 }));
        for (const id of [h1.id, h2.id]) await ageHold(id);
        const sweepFirst = h1.id < h2.id ? c1 : c2;
        expect((await w.owner.client.rpc("contact_merge", { p_tenant_id: w.tenantId, p_from_id: from, p_into_id: into })).error).toBeNull();
        const blocker = openOwnerSession();
        try {
          await blocker.send(`begin; select 1 from public.calls where id in ('${c1}', '${c2}') order by id for update;`);
          const blockerPid = await pidOf(blocker);
          const unmerging = Promise.resolve(w.owner.client.rpc("contact_unmerge", { p_tenant_id: w.tenantId, p_from_id: from }));
          expect(await waitBlocked(probe, blockerPid, 1, 3000)).toBe(true);
          const queued = await probe.send(
            `select c.id from pg_locks l join pg_stat_activity a on a.pid = l.pid join public.calls c on c.ctid = format('(%s,%s)', l.page, l.tuple)::tid
             where l.locktype = 'tuple' and l.granted and ${blockerPid} = any(pg_blocking_pids(a.pid));`,
          );
          const unmergeFirst = idPattern.exec(queued.text)?.[0];
          expect(unmergeFirst).toBeTruthy();
          if (unmergeFirst === sweepFirst) {
            // Same first call: no cycle is possible. Let the unmerge finish and set the round up again.
            await blocker.send("rollback;");
            await unmerging;
            ok(await cancelVisit(deps, w.tenantId, h1.id, "set-up"));
            ok(await cancelVisit(deps, w.tenantId, h2.id, "set-up"));
            continue;
          }
          const sweeping = env.job();
          expect(await waitBlocked(probe, blockerPid, 2, 5000)).toBe(true);
          await blocker.send("rollback;");
          const [u, swept] = await Promise.all([unmerging, sweeping]);
          if (u.error) problems.push(`round ${done}: contact_unmerge failed with ${u.error.code}`);
          if (swept.expiredHolds < 2) problems.push(`round ${done}: the sweep expired ${swept.expiredHolds} hold(s), the set-up needs two`);
          done += 1;
        } finally {
          blocker.close();
        }
        problems.push(...sink.splice(0).map((f) => `round ${done}: ${f}`));
      }
      expect(done).toBeGreaterThanOrEqual(Math.min(ROUNDS, 10));
    } finally {
      probe.close();
    }
    expect(problems).toEqual([]);
  }, LONG);
});
