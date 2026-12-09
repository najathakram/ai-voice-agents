import type { ActionCode } from "@/modules/customers/result";

export const FAILED = "That did not save. Try again.";
export const MERGE_ORDER = "This customer was merged again later. Undo the later merge first.";
export const NEW_JOB_UNDO_REFUSED = "That job has changed, so it was kept.";

/** What a failed change says. Only a merge that was merged again has its own words. */
export function failureMessage(code: ActionCode): string {
  return code === "merge_order" ? MERGE_ORDER : FAILED;
}

/**
 * What a failed Undo says, and whether the Undo button stays for another try. A refusal (not_found with a
 * wording given by the change) or a merge order problem is final: trying again cannot help. Anything else is
 * a plain failure and the person may try again.
 */
export function undoFailure(code: ActionCode, refused?: string): { message: string; retry: boolean } {
  if (code === "merge_order") return { message: MERGE_ORDER, retry: false };
  if (code === "not_found" && refused) return { message: refused, retry: false };
  return { message: FAILED, retry: true };
}
