/**
 * Triage rule for the Today queue: which calls need the owner. Pure and client-safe (no server-only).
 * The two PostgREST filters below MUST select exactly what needReason() / isHandled() say
 * (tests/integration/today-queue.test.ts proves it over all 81 combinations).
 */
import type { CallDisposition, CallStatus, FollowUpStatus } from "./types";

export type NeedReason = "flagged" | "failed" | "callback" | "lead" | "hung_up" | "unsorted" | "booking_pending" | "transfer_check";

export interface TriageInput {
  status: CallStatus;
  disposition: CallDisposition;
  followUpStatus: FollowUpStatus;
}

export function needReason(call: TriageInput): NeedReason | null {
  if (call.followUpStatus === "needs_action") return "flagged";
  if (call.followUpStatus === "done") return null;
  if (call.status === "in_progress") return null;
  if (call.status === "failed") return "failed";
  switch (call.disposition) {
    case "callback_requested":
      return "callback";
    case "lead_captured":
      return "lead";
    case "abandoned":
      return "hung_up";
    case "booking_pending":
      return "booking_pending";
    case "unknown":
      return "unsorted";
    case "transferred":
      // The provider does not say whether a transfer connected, so a person checks every one.
      return "transfer_check";
    default:
      return null;
  }
}

export function needsOwner(call: TriageInput): boolean {
  return needReason(call) !== null;
}

const AUTO_HANDLED: readonly CallDisposition[] = ["booked", "info_only", "spam"];

export function isHandled(call: TriageInput): boolean {
  if (call.followUpStatus === "done") return true;
  return call.followUpStatus === "none" && call.status === "completed" && AUTO_HANDLED.includes(call.disposition);
}

export const NEED_REASON_LABEL: Record<NeedReason, string> = {
  flagged: "Flagged for follow-up",
  failed: "The call failed before it finished",
  callback: "Asked for a call back",
  lead: "New lead to follow up",
  hung_up: "Hung up early",
  unsorted: "Not sorted yet, take a look",
  booking_pending: "Asked to book, not confirmed yet",
  transfer_check: "Transferred. Check it connected.",
};

/** Most urgent first: the need line a caller's card shows when it holds several open calls. */
export const NEED_URGENCY: readonly NeedReason[] = [
  "flagged",
  "failed",
  "callback",
  "booking_pending",
  "lead",
  "transfer_check",
  "hung_up",
  "unsorted",
];

export const NEEDS_OWNER_FILTER =
  "follow_up_status.eq.needs_action,and(follow_up_status.eq.none,status.eq.failed),and(follow_up_status.eq.none,status.eq.completed,disposition.in.(unknown,lead_captured,booking_pending,callback_requested,abandoned,transferred))";
export const HANDLED_FILTER =
  "follow_up_status.eq.done,and(follow_up_status.eq.none,status.eq.completed,disposition.in.(booked,info_only,spam))";
