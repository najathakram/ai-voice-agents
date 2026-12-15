import { describe, expect, it } from "vitest";
import { failureMessage, FAILED, FORBIDDEN, MERGE_ORDER, NEW_JOB_UNDO_REFUSED, NOT_FOUND, undoFailure } from "@/components/customers/messages";

describe("customer toast wording", () => {
  it("says the exact words for a merge that was merged again", () => {
    expect(MERGE_ORDER).toBe("This customer was merged again later. Undo the later merge first.");
    expect(failureMessage("merge_order")).toBe(MERGE_ORDER);
    expect(failureMessage("failed")).toBe(FAILED);
    expect(failureMessage("phone_in_use")).toBe(FAILED);
  });

  it("says the job was kept when the New job undo is refused, and offers no retry", () => {
    expect(NEW_JOB_UNDO_REFUSED).toBe("That job has changed, so it was kept.");
    expect(undoFailure("not_found", NEW_JOB_UNDO_REFUSED)).toEqual({ message: "That job has changed, so it was kept.", retry: false });
  });

  it("says the exact words for a refusal and for a change someone else made", () => {
    expect(FORBIDDEN).toBe("You do not have permission to do that.");
    expect(NOT_FOUND).toBe("Someone else changed this. Reload the page to see the latest.");
    expect(failureMessage("forbidden")).toBe(FORBIDDEN);
    expect(failureMessage("not_found")).toBe(NOT_FOUND);
  });

  it("keeps Undo available for a plain failure only", () => {
    expect(undoFailure("failed", NEW_JOB_UNDO_REFUSED)).toEqual({ message: FAILED, retry: true });
    expect(undoFailure("invalid")).toEqual({ message: FAILED, retry: true });
  });

  it("an Undo that fails with not_found or forbidden says why and drops the button, since a retry cannot work", () => {
    expect(undoFailure("not_found")).toEqual({ message: NOT_FOUND, retry: false });
    expect(undoFailure("forbidden")).toEqual({ message: FORBIDDEN, retry: false });
    expect(undoFailure("forbidden", NEW_JOB_UNDO_REFUSED)).toEqual({ message: FORBIDDEN, retry: false });
  });

  it("explains a merge order problem during an undo and stops offering the button", () => {
    expect(undoFailure("merge_order")).toEqual({ message: MERGE_ORDER, retry: false });
  });

  it("uses no en or em dashes", () => {
    for (const text of [FAILED, MERGE_ORDER, NEW_JOB_UNDO_REFUSED, FORBIDDEN, NOT_FOUND]) expect(text).not.toMatch(/[–—]/);
  });
});

describe("a save that someone else got in front of", () => {
  it("says so, and that the typed text is still there", async () => {
    const { CONFLICT } = await import("@/components/customers/messages");
    expect(CONFLICT).toBe("Someone else changed this while you were editing. Your text is still here.");
    expect(failureMessage("conflict")).toBe(CONFLICT);
  });
});

describe("a save after the session ended (Q65)", () => {
  it("says so instead of asking for another try", () => {
    expect(failureMessage("signed_out")).toBe("You have been signed out. Sign in to continue.");
    expect(undoFailure("signed_out").retry).toBe(false);
  });
});
