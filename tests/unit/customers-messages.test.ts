import { describe, expect, it } from "vitest";
import { failureMessage, FAILED, MERGE_ORDER, NEW_JOB_UNDO_REFUSED, undoFailure } from "@/components/customers/messages";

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

  it("keeps Undo available for a plain failure, and a not_found without a refusal wording is a plain failure", () => {
    expect(undoFailure("failed", NEW_JOB_UNDO_REFUSED)).toEqual({ message: FAILED, retry: true });
    expect(undoFailure("not_found")).toEqual({ message: FAILED, retry: true });
  });

  it("explains a merge order problem during an undo and stops offering the button", () => {
    expect(undoFailure("merge_order")).toEqual({ message: MERGE_ORDER, retry: false });
  });

  it("uses no en or em dashes", () => {
    for (const text of [FAILED, MERGE_ORDER, NEW_JOB_UNDO_REFUSED]) expect(text).not.toMatch(/[–—]/);
  });
});
