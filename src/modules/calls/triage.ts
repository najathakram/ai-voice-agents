/**
 * Triage rule for the Today queue: which calls need the owner. Pure and client-safe (no server-only).
 * The two PostgREST filters below MUST select exactly what needReason() / isHandled() say
 * (tests/integration/today-queue.test.ts proves it over all 81 combinations, and again once every open call is stale).
 */
import type { CallDisposition, CallStatus, CallUrgency, FollowUpStatus } from "./types";

export type NeedReason = "urgent" | "flagged" | "failed" | "callback" | "lead" | "hung_up" | "unsorted" | "booking_pending" | "transfer_check";

export interface TriageInput {
  status: CallStatus;
  disposition: CallDisposition;
  followUpStatus: FollowUpStatus;
  urgency: CallUrgency;
  /** The call's start (the `sort_at` column: coalesce(started_at, created_at)). Only read for an `in_progress` call. */
  sortAt?: string;
}

/** A call still `in_progress` this long after `sort_at` lost its end event: the owner takes a look. */
const STALE_IN_PROGRESS_MS = 2 * 3600 * 1000;

export function needReason(call: TriageInput, now: number = Date.now()): NeedReason | null {
  if (call.followUpStatus === "done") return null;
  // An emergency report needs a person whatever else the call was, until someone marks it done.
  if (call.urgency === "urgent") return "urgent";
  if (call.followUpStatus === "needs_action") return "flagged";
  if (call.status === "in_progress") return call.sortAt && now - Date.parse(call.sortAt) > STALE_IN_PROGRESS_MS ? "unsorted" : null;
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

export function needsOwner(call: TriageInput, now: number = Date.now()): boolean {
  return needReason(call, now) !== null;
}

const AUTO_HANDLED: readonly CallDisposition[] = ["booked", "info_only", "spam"];

export function isHandled(call: TriageInput): boolean {
  if (call.followUpStatus === "done") return true;
  return call.followUpStatus === "none" && call.urgency === "normal" && call.status === "completed" && AUTO_HANDLED.includes(call.disposition);
}

export const NEED_REASON_LABEL: Record<NeedReason, string> = {
  urgent: "Urgent call. Call them back now.",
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
  "urgent",
  "flagged",
  "failed",
  "callback",
  "booking_pending",
  "lead",
  "transfer_check",
  "hung_up",
  "unsorted",
];

export function needsOwnerFilter(now: number = Date.now()): string {
  const stale = new Date(now - STALE_IN_PROGRESS_MS).toISOString();
  return `follow_up_status.eq.needs_action,and(follow_up_status.eq.none,status.eq.failed),and(follow_up_status.eq.none,urgency.eq.urgent),and(follow_up_status.eq.none,status.eq.completed,disposition.in.(unknown,lead_captured,booking_pending,callback_requested,abandoned,transferred)),and(follow_up_status.eq.none,status.eq.in_progress,sort_at.lt.${stale})`;
}
export const HANDLED_FILTER =
  "follow_up_status.eq.done,and(follow_up_status.eq.none,urgency.eq.normal,status.eq.completed,disposition.in.(booked,info_only,spam))";
