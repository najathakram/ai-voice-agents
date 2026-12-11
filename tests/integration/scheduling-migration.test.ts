/**
 * P26: events written before the stamp existed (a person's, or an older version of ours) are adopted by their id, never
 * duplicated. A listing filtered by our stamp cannot show such an event, so adoption is the insert's 409, then a get of the
 * exact id, then one patch that adds the stamp. (Red F3, decision O2.)
 */
import { describe, expect, it } from "vitest";
import { confirmVisit } from "@/modules/scheduling/book";
import { defineWorld, hexOf, hold } from "../support/scheduling-world";

const w = defineWorld("sched-mig", { firstDay: 40 });

describe("an event without our property", () => {
  it("legacy event without property is adopted, not duplicated: 1 event under gen 0, stamped, no ask", async () => {
    const env = w.makeEnv();
    const staff = await env.newStaff(true);
    const v = await hold(w, env, staff, w.slot(15));
    const cal = env.calOf(staff);
    env.fake.seed(cal, { id: w.eventId(v.id, 0), startsAt: v.startsAt, endsAt: v.endsAt, summary: "synthetic legacy event", location: null });
    env.fake.strictIds = true; // Google says the id exists
    env.fake.everCreated.push([cal, w.eventId(v.id, 0)]);
    await confirmVisit(env.deps(), w.tenantId, v.id);
    await w.minutes(env, 3);
    const mine = env.fake.eventsWithPrefix(hexOf(v.id));
    expect(mine.map((m) => m.event.id)).toEqual([w.eventId(v.id, 0)]);
    expect(mine[0]!.event.tenant).toBe(w.tenantId);
    const s = await w.sync(v.id);
    expect(s.status).toBe("confirmed");
    expect(s.gen).toBe(0);
    expect(s.problem ?? null).toBeNull();
    expect(env.fake.count("create")).toBe(1);
  }, 60_000);
});
