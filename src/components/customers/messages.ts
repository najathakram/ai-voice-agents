import { SIGNED_OUT_MESSAGE } from "@/components/session/signed-out-notice";
import type { ActionCode } from "@/modules/customers/result";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";

export const FAILED = "That did not save. Try again.";
export const MERGE_ORDER = "This customer was merged again later. Undo the later merge first.";
export const NEW_JOB_UNDO_REFUSED = "That job has changed, so it was kept.";
export const FORBIDDEN = "You do not have permission to do that.";
export const CONFLICT = "Someone else changed this while you were editing. Your text is still here.";
export const NOT_FOUND = "Someone else changed this. Reload the page to see the latest.";

/** What a failed change says. A refusal, a change made by someone else and a merge order problem each have their own words. */
export function failureMessage(code: ActionCode): string {
  if (code === "merge_order") return MERGE_ORDER;
  if (code === "forbidden") return FORBIDDEN;
  if (code === "conflict") return CONFLICT;
  if (code === "signed_out") return SIGNED_OUT_MESSAGE;
  if (code === "stale_tenant") return STALE_TENANT_TEXT;
  if (code === "not_found") return NOT_FOUND;
  return FAILED;
}

/**
 * What a failed Undo says, and whether the Undo button stays for another try. A merge order problem, a refusal
 * (not_found, with a wording given by the change when it has one) and "not allowed" are final: trying again
 * cannot help. Anything else is a plain failure and the person may try again.
 */
export function undoFailure(code: ActionCode, refused?: string): { message: string; retry: boolean } {
  if (code === "merge_order") return { message: MERGE_ORDER, retry: false };
  if (code === "forbidden") return { message: FORBIDDEN, retry: false };
  if (code === "signed_out") return { message: SIGNED_OUT_MESSAGE, retry: false };
  if (code === "stale_tenant") return { message: STALE_TENANT_TEXT, retry: false };
  if (code === "not_found") return { message: refused ?? NOT_FOUND, retry: false };
  return { message: FAILED, retry: true };
}
