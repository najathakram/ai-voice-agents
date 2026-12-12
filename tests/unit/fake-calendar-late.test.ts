import { describe, expect, it } from "vitest";
import { FakeCalendar } from "../support/fake-calendar";

/**
 * The fake calendar's late writes (S2 step B): a write that was sent and lands later, held until a model test lets it
 * land. These tests only prove the fake keeps its stated assumptions (A1, A2, A3, P1); no database is needed.
 */

const times = { startsAt: "2030-01-01T15:00:00.000Z", endsAt: "2030-01-01T16:00:00.000Z" };
const input = (id: string) => ({ id, summary: "Visit", location: null, timeZone: "UTC", ...times });
const CAL = "cal-1";

describe("late writes (A1)", () => {
  it("a create that timed out is held, answers a timeout and does not exist until it lands", async () => {
    const fake = new FakeCalendar();
    fake.failNext("create", "late_timeout");
    expect(await fake.createEvent(CAL, input("e1"))).toEqual({ kind: "unknown", timedOut: true });
    expect(fake.event(CAL, "e1")).toBeUndefined();
    expect(fake.pending).toHaveLength(1);
    expect(await fake.getEvent(CAL, "e1")).toEqual({ kind: "not_found" });
    const landed = fake.landAll();
    expect(landed.map((w) => [w.op, w.eventId])).toEqual([["create", "e1"]]);
    expect(fake.event(CAL, "e1")?.startsAt).toBe(times.startsAt);
    expect(fake.pending).toHaveLength(0);
    expect(fake.landed).toHaveLength(1);
  });

  it("a 5xx that lands late answers `unknown` without a timeout flag", async () => {
    const fake = new FakeCalendar();
    fake.failNext("create", "late_5xx");
    expect(await fake.createEvent(CAL, input("e1"))).toEqual({ kind: "unknown" });
    expect(fake.hasPending(CAL, "e1", ["create"])).toBe(true);
  });

  it("only writes whose deadline has come land in landDue, and a shift moves the deadline", async () => {
    const fake = new FakeCalendar();
    fake.failNext("create", "late_timeout");
    await fake.createEvent(CAL, input("e1"));
    expect(fake.landDue()).toHaveLength(0); // still inside its window
    fake.shift(FakeCalendar.SETTLE_MS + 1000);
    expect(fake.landDue()).toHaveLength(1);
    expect(fake.event(CAL, "e1")).toBeDefined();
  });

  it("a shift moves stored events and pending writes back by the same amount", async () => {
    const fake = new FakeCalendar();
    await fake.createEvent(CAL, input("e1"));
    fake.failNext("patch", "late_timeout");
    await fake.patchEvent(CAL, "e1", { startsAt: "2030-01-02T15:00:00.000Z", endsAt: "2030-01-02T16:00:00.000Z", timeZone: "UTC" });
    fake.shift(3600_000);
    expect(fake.event(CAL, "e1")?.startsAt).toBe("2030-01-01T14:00:00.000Z");
    fake.landAll();
    expect(fake.event(CAL, "e1")?.startsAt).toBe("2030-01-02T14:00:00.000Z");
  });

  it("a delete that lands after a lookup that still shows the event (5xx delete, 200 lookup)", async () => {
    const fake = new FakeCalendar();
    await fake.createEvent(CAL, input("e1"));
    fake.failNext("delete", "late_5xx");
    expect(await fake.deleteEvent(CAL, "e1")).toEqual({ kind: "unknown" });
    expect((await fake.getEvent(CAL, "e1")).kind).toBe("ok");
    fake.landAll();
    expect(fake.event(CAL, "e1")).toBeUndefined();
  });

  it("a timeout that never lands leaves nothing pending", async () => {
    const fake = new FakeCalendar();
    fake.failNext("create", "timeout_never");
    expect(await fake.createEvent(CAL, input("e1"))).toEqual({ kind: "unknown", timedOut: true });
    expect(fake.pending).toHaveLength(0);
    expect(fake.event(CAL, "e1")).toBeUndefined();
  });

  it("an abort before the send and a token failure are not recorded as calls", async () => {
    const fake = new FakeCalendar();
    fake.failNext("create", "abort_before_send");
    fake.failNext("patch", "token_unknown");
    fake.failNext("delete", "abort_before_send");
    expect(await fake.createEvent(CAL, input("e1"))).toEqual({ kind: "unknown", timedOut: true });
    expect(await fake.patchEvent(CAL, "e1", { ...times, timeZone: "UTC" })).toEqual({ kind: "unknown" });
    expect(await fake.deleteEvent(CAL, "e1")).toEqual({ kind: "unknown", timedOut: true });
    expect(fake.calls).toEqual([]);
    expect(fake.callSeq).toEqual([]);
  });

  it("calls and landings share one counter, so a model test can tell what came after a release", async () => {
    const fake = new FakeCalendar();
    fake.failNext("create", "late_timeout");
    await fake.createEvent(CAL, input("e1"));
    const afterSend = fake.callSeq[fake.callSeq.length - 1]!;
    fake.landAll();
    expect(fake.landed[0]!.seq).toBeGreaterThan(afterSend);
  });

  it("onLand is called before the write is applied", async () => {
    const fake = new FakeCalendar();
    fake.failNext("create", "late_timeout");
    await fake.createEvent(CAL, input("e1"));
    let seen: string | undefined = "not called";
    fake.onLand = (w) => void (seen = fake.event(CAL, w.eventId)?.id);
    fake.landAll();
    expect(seen).toBeUndefined();
    expect(fake.event(CAL, "e1")).toBeDefined();
  });

  it("clearFaults leaves pending writes alone", async () => {
    const fake = new FakeCalendar();
    fake.failNext("create", "late_timeout");
    await fake.createEvent(CAL, input("e1"));
    fake.clearFaults();
    expect(fake.pending).toHaveLength(1);
  });
});

describe("assumptions A2, A3 and P1", () => {
  it("A2: with strictIds a used id answers duplicate even after a delete; without it the old behaviour stays", async () => {
    const strict = new FakeCalendar();
    strict.strictIds = true;
    await strict.createEvent(CAL, input("e1"));
    await strict.deleteEvent(CAL, "e1");
    expect(await strict.createEvent(CAL, input("e1"))).toEqual({ kind: "duplicate" });
    const loose = new FakeCalendar();
    await loose.createEvent(CAL, input("e1"));
    await loose.deleteEvent(CAL, "e1");
    expect((await loose.createEvent(CAL, input("e1"))).kind).toBe("ok");
  });

  it("A3: a write that answered 2xx is visible to the next get", async () => {
    const fake = new FakeCalendar();
    expect((await fake.createEvent(CAL, input("e1"))).kind).toBe("ok");
    expect((await fake.getEvent(CAL, "e1")).kind).toBe("ok");
    expect((await fake.patchEvent(CAL, "e1", { startsAt: "2030-01-03T15:00:00.000Z", endsAt: "2030-01-03T16:00:00.000Z", timeZone: "UTC" })).kind).toBe("ok");
    const got = await fake.getEvent(CAL, "e1");
    expect(got.kind === "ok" && got.value.startsAt).toBe("2030-01-03T15:00:00.000Z");
    await fake.deleteEvent(CAL, "e1");
    expect((await fake.getEvent(CAL, "e1")).kind).toBe("not_found");
  });

  it("P1: a patch on a deleted event answers unknown (as the real adapter does; an unused id is a plain not_found), and a late patch does not bring it back", async () => {
    const fake = new FakeCalendar();
    await fake.createEvent(CAL, input("e1"));
    fake.failNext("patch", "late_timeout");
    await fake.patchEvent(CAL, "e1", { ...times, timeZone: "UTC" });
    await fake.deleteEvent(CAL, "e1");
    expect((await fake.patchEvent(CAL, "e1", { ...times, timeZone: "UTC" })).kind).toBe("unknown");
    expect((await fake.patchEvent(CAL, "never-used", { ...times, timeZone: "UTC" })).kind).toBe("not_found");
    fake.landAll();
    expect(fake.event(CAL, "e1")).toBeUndefined();
  });
});

describe("hooks", () => {
  it("beforeWrite runs for writes only and before the fault applies", async () => {
    const fake = new FakeCalendar();
    const seen: string[] = [];
    fake.beforeWrite = async (op) => void seen.push(op);
    await fake.getEvent(CAL, "e1");
    await fake.createEvent(CAL, input("e1"));
    await fake.patchEvent(CAL, "e1", { ...times, timeZone: "UTC" });
    await fake.deleteEvent(CAL, "e1");
    expect(seen).toEqual(["create", "patch", "delete"]);
  });
});
