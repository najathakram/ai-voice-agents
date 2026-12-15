import { describe, expect, it } from "vitest";
import { callerKey, countCallers, groupByCaller, mostUrgentReason, paneReason, urgentFirst } from "@/modules/calls/group";
import type { NeedReason } from "@/modules/calls/triage";

const call = (id: string, callerE164: string | null, callerWithheld = false) => ({ id, callerE164, callerWithheld });

describe("callerKey", () => {
  it("normalises to digits so the same number written two ways is one caller", () => {
    expect(callerKey(call("a", "+15550100411"))).toBe("15550100411");
    expect(callerKey(call("b", "+1 (555) 010-0411"))).toBe("15550100411");
  });
  it("is null for a withheld or missing number", () => {
    expect(callerKey(call("a", null, true))).toBeNull();
    expect(callerKey(call("b", "+15550100411", true))).toBeNull();
    expect(callerKey(call("c", null))).toBeNull();
    expect(callerKey(call("d", ""))).toBeNull();
  });
});

describe("groupByCaller", () => {
  it("groups by number, keeps newest-first order and first-seen group order", () => {
    const rows = [call("1", "+15550100411"), call("2", "+15550100412"), call("3", "+15550100411"), call("4", "+15550100411")];
    expect(groupByCaller(rows).map((g) => g.map((c) => c.id))).toEqual([["1", "3", "4"], ["2"]]);
  });
  it("never groups withheld or missing numbers", () => {
    const rows = [call("1", null, true), call("2", null, true), call("3", null), call("4", null)];
    expect(groupByCaller(rows)).toHaveLength(4);
  });
  it("counts callers, not calls", () => {
    const rows = [call("1", "+15550100411"), call("2", "+15550100411"), call("3", null, true), call("4", null, true)];
    expect(countCallers(rows)).toBe(3);
  });
});

describe("mostUrgentReason", () => {
  const pick = (...r: (NeedReason | null)[]) => mostUrgentReason(r);
  it("takes the most urgent open call's reason", () => {
    expect(pick("unsorted", "callback")).toBe("callback");
    expect(pick("hung_up", "transfer_check", "lead")).toBe("lead");
    expect(pick("unsorted", "failed", "callback")).toBe("failed");
    expect(pick("callback", "flagged")).toBe("flagged");
  });
  it("ignores calls that are not open and is null when none is open", () => {
    expect(pick(null, "unsorted")).toBe("unsorted");
    expect(pick(null, null)).toBeNull();
  });
});

describe("paneReason (T1: the pane agrees with the card)", () => {
  it("shows the pane call's own reason when nothing else is more urgent", () => {
    expect(paneReason("unsorted", [])).toEqual({ reason: "unsorted", from: null });
    expect(paneReason("callback", [{ reason: "unsorted", clock: "8:18 PM" }])).toEqual({ reason: "callback", from: null });
  });
  it("shows the caller's most urgent reason and which call it comes from", () => {
    expect(paneReason("unsorted", [{ reason: "callback", clock: "8:18 PM" }, { reason: "hung_up", clock: "7:00 PM" }])).toEqual({
      reason: "callback",
      from: "8:18 PM",
    });
  });
  it("works when the shown call needs nobody", () => {
    expect(paneReason(null, [{ reason: "lead", clock: "9:02 AM" }])).toEqual({ reason: "lead", from: "9:02 AM" });
    expect(paneReason(null, [])).toEqual({ reason: null, from: null });
  });
});

describe("urgentFirst", () => {
  const card = (id: string, reason: NeedReason | null) => ({ id, reason });
  it("puts urgent cards first and keeps every other order", () => {
    const got = urgentFirst([card("a", "callback"), card("b", "urgent"), card("c", "lead"), card("d", "urgent")]);
    expect(got.map((c) => c.id)).toEqual(["b", "d", "a", "c"]);
  });
  it("leaves a list with no urgent card as it was", () => {
    const list = [card("a", "lead"), card("b", null)];
    expect(urgentFirst(list)).toEqual(list);
  });
  it("an urgent reason outranks every other in the caller's card", () => {
    expect(mostUrgentReason(["callback", "urgent", "flagged"])).toBe("urgent");
  });
});
