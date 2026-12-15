import { describe, expect, it } from "vitest";
import { emptyListText, lengthText, parseRefundReview } from "@/modules/platform/refund-review";

const ID = "11111111-1111-4111-8111-111111111111";
const base = {
  ok: true, id: ID, state: "proposed", hold_reason: null, amount_cents: 59_900, paid_at: "2026-12-01T10:00:00Z", window_ends_at: "2026-12-15T10:00:00Z",
  first_real_call_at: null, first_real_call_seconds: null, result: "unknown", complete: true, facts_key: "abc", undecided: 0, deleted: 0,
  candidates: [{ id: ID, started_at: "2026-12-05T10:00:00Z", seconds: 75, disposition: "unknown", labels: ["no_caller_id"] }],
  last_checked_at: null, forwarding_set: false,
};

describe("the refund card's read (Q51)", () => {
  it("accepts the database answer, calls the refusal absent and anything else unreadable", () => {
    expect(parseRefundReview(base)).toMatchObject({ state: "proposed", facts_key: "abc" });
    expect(parseRefundReview({ error: "not_found" })).toBe("absent");
    expect(parseRefundReview({ ...base, result: "live" })).toBeNull();
    expect(parseRefundReview({ ...base, candidates: [{ ...base.candidates[0], labels: ["caller +15550001234"] }] })).toBeNull();
    expect(parseRefundReview(null)).toBeNull();
  });

  it("says why a list is empty: nothing found, or some calls could not be checked", () => {
    expect(emptyListText({ result: "none", candidates: [], undecided: 0, deleted: 0 })).toBe("No calls found in our records.");
    expect(emptyListText({ result: "unknown", candidates: [], undecided: 2, deleted: 0 })).toBe("No calls to pick, but some calls could not be checked.");
    expect(emptyListText({ result: "unknown", candidates: base.candidates as never, undecided: 0, deleted: 0 })).toBeNull();
  });

  it("writes a call length in plain words", () => {
    expect([lengthText(45), lengthText(95), lengthText(120)]).toEqual(["45 s", "1 m 35 s", "2 m 0 s"]);
  });
});
