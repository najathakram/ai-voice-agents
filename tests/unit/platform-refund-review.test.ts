import { describe, expect, it } from "vitest";
import { STALE_REFUND_TEXT, emptyListText, lengthText, parseRefundReview, refundFailText, releaseAmount, windowIsOver } from "@/modules/platform/refund-review";

const ID = "11111111-1111-4111-8111-111111111111";
const base = {
  ok: true, id: ID, state: "proposed", hold_reason: null, amount_cents: 59_900, paid_at: "2026-12-01T10:00:00Z", window_ends_at: "2026-12-15T10:00:00Z",
  first_real_call_at: null, first_real_call_seconds: null, result: "unknown", complete: true, facts_key: "abc", undecided: 0, deleted: 0,
  candidates: [{ id: ID, started_at: "2026-12-05T10:00:00Z", seconds: 75, disposition: "unknown", labels: ["no_caller_id"] }],
  last_checked_at: null, forwarding_set: false,
};

describe("the refund card's read (Q51)", () => {
  it("the 14 days are over at exactly window_ends_at (half open), so the card says ended", () => {
    const end = Date.parse(base.window_ends_at);
    expect(windowIsOver(base, end - 1)).toBe(false);
    expect(windowIsOver(base, end)).toBe(true);
  });

  it("the stale text names a list only where the move depends on the list; any other refusal says its own words", () => {
    expect(refundFailText("stale", true)).toBe(STALE_REFUND_TEXT);
    expect(refundFailText("stale", false)).not.toBe(STALE_REFUND_TEXT);
    expect(refundFailText("stale", false)).not.toContain("calls below");
    expect(refundFailText("failed", true)).not.toBe(STALE_REFUND_TEXT);
  });

  it("the amount field takes the forms the rest of the app takes, and a refusal says why (Q85)", () => {
    expect(releaseAmount("599")).toEqual({ cents: 59_900, issue: null });
    expect(releaseAmount("$599")).toEqual({ cents: 59_900, issue: null });
    expect(releaseAmount("1,000.50")).toEqual({ cents: 100_050, issue: null });
    expect(releaseAmount("599.00")).toEqual({ cents: 59_900, issue: null });
    expect(releaseAmount("abc")).toEqual({ cents: null, issue: "Enter the amount in dollars, such as 599 or 1,000.50." });
    expect(releaseAmount("")).toMatchObject({ cents: null, issue: expect.stringContaining("such as 599") });
    expect(releaseAmount("0")).toEqual({ cents: null, issue: "Enter an amount above $0." });
    expect(releaseAmount("1,000,000.01")).toEqual({ cents: null, issue: "The most you can send back is $1,000,000.00." });
    expect(releaseAmount("1,000,000")).toEqual({ cents: 100_000_000, issue: null });
  });

  it("accepts the database answer, calls the refusal absent and anything else unreadable", () => {
    expect(parseRefundReview(base)).toMatchObject({ state: "proposed", facts_key: "abc" });
    expect(parseRefundReview({ error: "not_found" })).toBe("absent");
    expect(parseRefundReview({ ...base, result: "live" })).toBeNull();
    expect(parseRefundReview({ ...base, candidates: [{ ...base.candidates[0], labels: ["caller +15550001234"] }] })).toBeNull();
    expect(parseRefundReview(null)).toBeNull();
  });

  it("says why a list is empty: nothing found, or some calls could not be checked", () => {
    expect(emptyListText({ result: "none", candidates: [] })).toBe("No calls found in our records.");
    expect(emptyListText({ result: "unknown", candidates: [] })).toBe("No calls to pick, but some calls could not be checked.");
    expect(emptyListText({ result: "unknown", candidates: base.candidates as never })).toBeNull();
  });

  it("writes a call length in plain words", () => {
    expect([lengthText(45), lengthText(95), lengthText(120)]).toEqual(["45 s", "1 m 35 s", "2 m 0 s"]);
  });
});
