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
  ["completed", "transferred", "none", null],
  ["completed", "info_only", "none", null],
  ["completed", "spam", "none", null],
  ["completed", "booking_pending", "none", "booking_pending"],
  ["completed", "booking_pending", "done", null],
  ["completed", "booking_pending", "needs_action", "flagged"],
  ["failed", "booking_pending", "none", "failed"],
];

describe("needReason", () => {
  it.each(rows)("(%s, %s, %s) -> %s", (status, disposition, followUpStatus, expected) => {
    expect(needReason({ status, disposition, followUpStatus })).toBe(expected);
    expect(needsOwner({ status, disposition, followUpStatus })).toBe(expected !== null);
  });
});

describe("isHandled", () => {
  it("done is handled", () => {
    expect(isHandled({ status: "completed", disposition: "unknown", followUpStatus: "done" })).toBe(true);
  });
  it("completed booked with no follow-up is handled", () => {
    expect(isHandled({ status: "completed", disposition: "booked", followUpStatus: "none" })).toBe(true);
  });
  it("waiting on a booking is not handled until the visit is confirmed", () => {
    expect(isHandled({ status: "completed", disposition: "booking_pending", followUpStatus: "none" })).toBe(false);
  });
  it("in progress is not handled", () => {
    expect(isHandled({ status: "in_progress", disposition: "unknown", followUpStatus: "none" })).toBe(false);
  });
  it("unsorted is not handled", () => {
    expect(isHandled({ status: "completed", disposition: "unknown", followUpStatus: "none" })).toBe(false);
  });
});
