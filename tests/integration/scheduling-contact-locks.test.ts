/**
 * P19 guards: confirming a HELD visit that names its customer (a contact, no job) takes the customer's lock before the
 * person's and the visit's, like hold, move, cancel and contact_merge do. Before the fix it locked staff and visit and
 * reached the contact only at the end, through the history row, and deadlocked (40P01) with the two writers below.
 * Same method as scheduling-concurrency.test.ts: a psql session HOLDS the contact until the database shows both callers
 * queued on it, in a fixed order, so no wall clock and no luck decide anything. Each test asserts that the callers queued.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { confirmVisit, holdVisit, type Deps } from "@/modules/scheduling/book";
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
 * Holds `contact` FOR UPDATE, starts `first` and then `second` (each is a function that returns a promise) and waits until
 * both are queued on a lock, in that order; then lets go and returns both answers.
 */
async function queueBehindContact<A, B>(contact: string, first: [string, () => Promise<A>], second: [string, () => Promise<B>]): Promise<[A, B]> {
  const blocker = openOwnerSession();
  const probe = openOwnerSession();
  try {
    await blocker.send(`begin; select 1 from public.contacts where id = '${contact}' for update;`);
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
