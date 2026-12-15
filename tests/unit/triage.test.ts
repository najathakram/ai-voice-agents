import { describe, expect, it } from "vitest";
import { isHandled, needReason, needsOwner, type NeedReason } from "@/modules/calls/triage";
import type { CallDisposition, CallStatus, FollowUpStatus } from "@/modules/calls/types";

type Row = [CallStatus, CallDisposition, FollowUpStatus, NeedReason | null];

const rows: Row[] = [
  ["completed", "unknown", "none", "unsorted"],
  ["completed", "booked", "none", null],
  ["completed", "booked", "needs_action", "flagged"],
  ["completed", "callback_requested", "none", "callback"],
  ["completed", "callback_requested", "done", null],
  ["failed", "unknown", "none", "failed"],
  ["failed", "spam", "none", "failed"],
  ["failed", "unknown", "done", null],
  ["in_progress", "unknown", "none", null],
  ["in_progress", "unknown", "needs_action", "flagged"],
  ["completed", "abandoned", "none", "hung_up"],
  ["completed", "lead_captured", "none", "lead"],
  ["completed", "transferred", "none", "transfer_check"],
  ["completed", "transferred", "done", null],
  ["completed", "transferred", "needs_action", "flagged"],
  ["failed", "transferred", "none", "failed"],
  ["in_progress", "transferred", "none", null],
  ["completed", "info_only", "none", null],
  ["completed", "spam", "none", null],
  ["completed", "booking_pending", "none", "booking_pending"],
  ["completed", "booking_pending", "done", null],
  ["completed", "booking_pending", "needs_action", "flagged"],
  ["failed", "booking_pending", "none", "failed"],
];

describe("needReason", () => {
  it.each(rows)("(%s, %s, %s) -> %s", (status, disposition, followUpStatus, expected) => {
    expect(needReason({ status, disposition, followUpStatus, urgency: "normal" })).toBe(expected);
    expect(needsOwner({ status, disposition, followUpStatus, urgency: "normal" })).toBe(expected !== null);
  });
});

describe("a call stuck in progress", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3600 * 1000).toISOString();
  const c = (sortAt: string, followUpStatus: FollowUpStatus = "none") => ({ status: "in_progress" as const, disposition: "unknown" as const, followUpStatus, sortAt, urgency: "normal" as const });
  it("is left alone for 2 hours, then needs the owner as unsorted", () => {
    expect(needReason(c(at(1.9)), now)).toBeNull();
    expect(needReason(c(at(2.1)), now)).toBe("unsorted");
  });
  it("still obeys follow-up: flagged wins, done hides it", () => {
    expect(needReason(c(at(5), "needs_action"), now)).toBe("flagged");
    expect(needReason(c(at(5), "done"), now)).toBeNull();
  });
});

describe("isHandled", () => {
  it("done is handled", () => {
    expect(isHandled({ status: "completed", disposition: "unknown", followUpStatus: "done", urgency: "normal" })).toBe(true);
  });
  it("completed booked with no follow-up is handled", () => {
    expect(isHandled({ status: "completed", disposition: "booked", followUpStatus: "none", urgency: "normal" })).toBe(true);
  });
  it("waiting on a booking is not handled until the visit is confirmed", () => {
    expect(isHandled({ status: "completed", disposition: "booking_pending", followUpStatus: "none", urgency: "normal" })).toBe(false);
  });
  it("a transfer is not handled until a person marks it done", () => {
    expect(isHandled({ status: "completed", disposition: "transferred", followUpStatus: "none", urgency: "normal" })).toBe(false);
    expect(isHandled({ status: "completed", disposition: "transferred", followUpStatus: "done", urgency: "normal" })).toBe(true);
  });
  it("spam stays handled", () => {
    expect(isHandled({ status: "completed", disposition: "spam", followUpStatus: "none", urgency: "normal" })).toBe(true);
  });
  it("in progress is not handled", () => {
    expect(isHandled({ status: "in_progress", disposition: "unknown", followUpStatus: "none", urgency: "normal" })).toBe(false);
  });
  it("unsorted is not handled", () => {
    expect(isHandled({ status: "completed", disposition: "unknown", followUpStatus: "none", urgency: "normal" })).toBe(false);
  });
});

describe("an urgent call", () => {
  const u = (status: CallStatus, disposition: CallDisposition, followUpStatus: FollowUpStatus) => ({ status, disposition, followUpStatus, urgency: "urgent" as const });
  it("needs the owner whatever else it is, until someone marks it done", () => {
    expect(needReason(u("completed", "info_only", "none"))).toBe("urgent");
    expect(needReason(u("completed", "booked", "needs_action"))).toBe("urgent");
    expect(needReason(u("in_progress", "unknown", "none"))).toBe("urgent");
    expect(needReason(u("failed", "unknown", "none"))).toBe("urgent");
    expect(needReason(u("completed", "info_only", "done"))).toBeNull();
  });
  it("is never handled by itself", () => {
    expect(isHandled(u("completed", "info_only", "none"))).toBe(false);
    expect(isHandled(u("completed", "spam", "none"))).toBe(false);
    expect(isHandled(u("completed", "info_only", "done"))).toBe(true);
  });
});
