/**
 * P19 guards: confirming a HELD visit that names its customer (a contact, no job) takes the customer's lock before the
 * person's and the visit's, like hold, move, cancel and contact_merge do. Before the fix it locked staff and visit and
 * reached the contact only at the end, through the history row, and deadlocked (40P01) with the two writers below.
 * Same method as scheduling-concurrency.test.ts: a psql session HOLDS the contact until the database shows both callers
 * queued on it, in a fixed order, so no wall clock and no luck decide anything. Each test asserts that the callers queued.
 * Q165: contact_merge also moves the customer's visits, so it queues behind and ahead of the writers of those visits.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { cancelVisit, confirmVisit, holdVisit, moveVisit, type Deps } from "@/modules/scheduling/book";
import { newCall, newContact, recording, sink, waitLockWaiters } from "../support/concurrency";
import { openOwnerSession } from "../support/owner-sql";
import { db, defineWorld, hold, ok } from "../support/scheduling-world";

const w = defineWorld("sched-contact-locks", { firstDay: 5 });
const ROUNDS = Math.min(Number(process.env.CONC_ROUNDS ?? 15), 5);

beforeEach(() => void (sink.length = 0));

let env: ReturnType<typeof w.makeEnv>;
let deps: Deps;
beforeEach(() => {
  env ??= w.makeEnv({ service: recording(db) });
  deps ??= env.deps(recording(w.owner.client));
});

/**
 * Holds `row` (a table and a where clause) FOR UPDATE, starts `first` and then `second` (each is a function that returns a promise) and waits until
 * both are queued on a lock, in that order; then lets go and returns both answers.
 */
async function queueBehind<A, B>(row: string, first: [string, () => Promise<A>], second: [string, () => Promise<B>]): Promise<[A, B]> {
  const blocker = openOwnerSession();
  const probe = openOwnerSession();
  try {
    await blocker.send(`begin; select 1 from public.${row} for update;`);
    const a = first[1]();
    expect(await waitLockWaiters(probe, [first[0]], 1, 5000)).toBe(true);
    const b = second[1]();
    expect(await waitLockWaiters(probe, [first[0], second[0]], 2, 5000)).toBe(true);
    await blocker.send("rollback;");
    return [await a, await b];
  } finally {
    blocker.close();
    probe.close();
  }
}

const queueBehindContact = <A, B>(contact: string, first: [string, () => Promise<A>], second: [string, () => Promise<B>]) =>
  queueBehind(`contacts where id = '${contact}'`, first, second);

describe(`${ROUNDS} rounds: confirming a held visit that names its customer, no job (P19)`, () => {
  it("against a second hold for the same customer and the same person: both succeed, no 40P01", async () => {
    // The hold locks the customer, then the person. The old confirm held the person and the visit and then asked for the
    // customer (the history row): the hold got the customer first, wanted the person, and the two waited for each other.
    const problems: string[] = [];
    for (let i = 0; i < ROUNDS; i += 1) {
      const contact = await newContact(w);
      const s = await env.newStaff(false);
      const v = await hold(w, env, s, w.slot(15), { contactId: contact });
      const [again, confirmed] = await queueBehindContact(
        contact,
        ["appointment_hold", () => holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: w.typeId, startsAt: w.slot(17), contactId: contact })],
        ["appointment_confirm", () => confirmVisit(deps, w.tenantId, v.id)],
      );
      if (!again.ok) problems.push(`round ${i}: the second hold answered ${again.code}`);
      if (!confirmed.ok) problems.push(`round ${i}: the confirm answered ${confirmed.code}`);
      problems.push(...sink.splice(0).map((f) => `round ${i}: ${f}`));
      w.nextDay();
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("against contact_merge of that customer (a visit from a call the customer made): both succeed, no 40P01", async () => {
    // The merge locks both customers and then updates the customer's calls; the old confirm held the call (the booking
    // status) and then asked for the customer: a cycle.
    const problems: string[] = [];
    const merger = recording(w.owner.client);
    for (let i = 0; i < ROUNDS; i += 1) {
      const [from, into] = [await newContact(w), await newContact(w)];
      const call = await newCall(w, from);
      const s = await env.newStaff(false);
      const v = ok(await holdVisit(deps, { tenantId: w.tenantId, staffId: s, appointmentTypeId: w.typeId, startsAt: w.slot(15), contactId: from, sourceCallId: call }));
      const [merged, confirmed] = await queueBehindContact(
        from,
        ["contact_merge", () => Promise.resolve(merger.rpc("contact_merge", { p_tenant_id: w.tenantId, p_from_id: from, p_into_id: into }))],
        ["appointment_confirm", () => confirmVisit(deps, w.tenantId, v.id)],
      );
      if (merged.error) problems.push(`round ${i}: the merge failed with ${merged.error.code}`);
      if (!confirmed.ok) problems.push(`round ${i}: the confirm answered ${confirmed.code}`);
      problems.push(...sink.splice(0).map((f) => `round ${i}: ${f}`));
      w.nextDay();
    }
    expect(problems).toEqual([]);
  }, 120_000);
});

describe(`${ROUNDS} rounds: contact_merge moves the customer's visits (Q165)`, () => {
  const merge = (client: ReturnType<typeof recording>, from: string, into: string) => () =>
    Promise.resolve(client.rpc("contact_merge", { p_tenant_id: w.tenantId, p_from_id: from, p_into_id: into }));

  it("against a cancel or a move of the same visit: both succeed and the history line is on the kept customer", async () => {
    // The merge is queued first. The other writer read the visit under the old customer, so after the wait it must notice
    // that the customer changed and lock the kept one.
    const problems: string[] = [];
    const merger = recording(w.owner.client);
    for (let i = 0; i < ROUNDS; i += 1) {
      const [from, into] = [await newContact(w), await newContact(w)];
      const s = await env.newStaff(false);
      const v = await hold(w, env, s, w.slot(15), { contactId: from });
      ok(await confirmVisit(deps, w.tenantId, v.id));
      const cancel = i % 2 === 0;
      const [merged, changed] = await queueBehindContact(
        from,
        ["contact_merge", merge(merger, from, into)],
        cancel
          ? ["appointment_cancel", () => cancelVisit(deps, w.tenantId, v.id)]
          : ["appointment_move", () => moveVisit(deps, { tenantId: w.tenantId, id: v.id, startsAt: w.slot(17) })],
      );
      if (merged.error) problems.push(`round ${i}: the merge failed with ${merged.error.code}`);
      if (!changed.ok) problems.push(`round ${i}: the ${cancel ? "cancel" : "move"} answered ${changed.code}`);
      const line = await db.from("contact_events").select("contact_id").eq("tenant_id", w.tenantId)
        .eq("kind", cancel ? "visit_cancelled" : "visit_moved").eq("meta->>appointment_id", v.id);
      if (line.data?.length !== 1 || line.data[0]!.contact_id !== into) problems.push(`round ${i}: the line is not on the kept customer`);
      problems.push(...sink.splice(0).map((f) => `round ${i}: ${f}`));
      w.nextDay();
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("against a calendar connection of the person with those visits: both succeed, no 40P01", async () => {
    // The merge is held at its lowest visit id. A merge that did not take the person first would let the connection write
    // the person's other visits and then queue on that one, while the merge went on to ask for the others: a cycle.
    const problems: string[] = [];
    const merger = recording(w.owner.client);
    for (let i = 0; i < ROUNDS; i += 1) {
      const [from, into] = [await newContact(w), await newContact(w)];
      const s = await env.newStaff(false);
      const ids: string[] = [];
      for (let n = 0; n < 6; n += 1) {
        const v = await hold(w, env, s, w.slot(13 + n), { contactId: from });
        ok(await confirmVisit(deps, w.tenantId, v.id));
        ids.push(v.id);
      }
      const [merged, connectionId] = await queueBehind(
        `appointments where id = '${[...ids].sort()[0]}'`,
        ["contact_merge", merge(merger, from, into)],
        ["calendar_connection_save_service", () => env.connect(s)],
      );
      if (merged.error) problems.push(`round ${i}: the merge failed with ${merged.error.code}`);
      const rows = await db.from("appointments").select("contact_id, calendar_connection_id").in("id", ids);
      const moved = (rows.data ?? []).filter((r) => r.contact_id === into && r.calendar_connection_id === connectionId);
      if (moved.length !== ids.length) problems.push(`round ${i}: ${moved.length} of ${ids.length} visits are moved and connected`);
      problems.push(...sink.splice(0).map((f) => `round ${i}: ${f}`));
      w.nextDay();
    }
    expect(problems).toEqual([]);
  }, 120_000);
});
