import { beforeEach, describe, expect, it, vi } from "vitest";

const recordSignalAction = vi.fn();
vi.mock("@/modules/measurement/actions", () => ({ recordSignalAction: (...a: unknown[]) => recordSignalAction(...a) }));

import { recordSignal } from "@/lib/signals";
import { FEEDBACK_LABEL, FEEDBACK_REASONS, feedbackNeedLine, isFeedbackReason } from "@/modules/calls/feedback";
import { OUTCOME_FILTERS, outcomeHelp, outcomeHref, outcomeLabel, parseOutcome } from "@/modules/calls/outcome-filter";
import { SIGNAL_ACTIONS, SIGNAL_AREAS, SIGNALS } from "@/modules/measurement/signals";

const DASH = /[–—]/;

describe("feedback reasons", () => {
  it("has one plain label per reason, in the words of the brief, and no en or em dashes", () => {
    expect(FEEDBACK_REASONS).toHaveLength(7);
    expect(FEEDBACK_LABEL.wrong_price).toBe("It gave a wrong price");
    expect(FEEDBACK_LABEL.should_have_transferred).toBe("It should have put the caller through to us");
    expect(FEEDBACK_LABEL.other).toBe("Something else");
    for (const r of FEEDBACK_REASONS) {
      expect(FEEDBACK_LABEL[r]).not.toMatch(DASH);
      expect(feedbackNeedLine(r)).not.toMatch(DASH);
    }
  });
  it("recognises only the seven reasons", () => {
    expect(isFeedbackReason("wrong_price")).toBe(true);
    expect(isFeedbackReason("rude")).toBe(false);
    expect(isFeedbackReason(null)).toBe(false);
  });
});

describe("outcome filter", () => {
  it("lists the twelve chips in the order of the brief (Done follows Needs you)", () => {
    expect(OUTCOME_FILTERS.map((f) => f.label)).toEqual([
      "All calls", "Needs you", "Done", "Booked", "Waiting on a booking", "Lead", "Call back",
      "Transferred", "Questions only", "Hung up", "Spam", "Not sorted yet",
    ]);
    for (const f of OUTCOME_FILTERS) expect(f.label).not.toMatch(DASH);
  });
  it("gives only Transferred a help text, in the brief's words", () => {
    expect(outcomeHelp("transferred")).toBe("We passed the call to you. We cannot see whether it was answered.");
    expect(OUTCOME_FILTERS.filter((f) => outcomeHelp(f.value) !== null).map((f) => f.value)).toEqual(["transferred"]);
  });
  it("reads the URL, including the two old needs links, and ignores junk", () => {
    expect(parseOutcome({ outcome: "booked" })).toBe("booked");
    expect(parseOutcome({ outcome: ["spam", "booked"] })).toBe("spam");
    expect(parseOutcome({ needs: "1" })).toBe("needs");
    expect(parseOutcome({ followUp: "needs_action" })).toBe("needs");
    expect(parseOutcome({ outcome: "<script>" })).toBe("all");
    expect(parseOutcome({ outcome: "booked", needs: "1" })).toBe("booked");
    expect(parseOutcome({})).toBe("all");
  });
  it("builds hrefs that keep the number search", () => {
    expect(outcomeHref("all", "")).toBe("/calls");
    expect(outcomeHref("needs", "")).toBe("/calls?outcome=needs");
    expect(outcomeHref("lead_captured", "555 0100")).toBe("/calls?outcome=lead_captured&q=555+0100");
    expect(outcomeLabel("booking_pending")).toBe("Waiting on a booking");
  });
});

describe("usage signals", () => {
  beforeEach(() => recordSignalAction.mockReset());
  it("matches the database vocabulary", () => {
    expect(SIGNALS).toEqual(["undo_used", "undo_refused", "save_failed"]);
    expect(SIGNAL_AREAS).toHaveLength(7);
    expect(SIGNAL_ACTIONS).toEqual(["call.follow_up", "call.feedback", "call.undo", "customer.change", "customer.undo"]);
  });
  it("is fire and forget: returns nothing at once and passes only enums", () => {
    recordSignalAction.mockResolvedValue(undefined);
    expect(recordSignal("save_failed", "calls", "call.follow_up")).toBeUndefined();
    expect(recordSignalAction).toHaveBeenCalledWith({ signal: "save_failed", area: "calls", action: "call.follow_up" });
  });
  it("swallows a rejected action and a throwing one", async () => {
    recordSignalAction.mockRejectedValueOnce(new Error("boom"));
    expect(() => recordSignal("undo_used", "today", "call.undo")).not.toThrow();
    recordSignalAction.mockImplementationOnce(() => {
      throw new Error("sync boom");
    });
    expect(() => recordSignal("undo_used", "today", "call.undo")).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });
});
