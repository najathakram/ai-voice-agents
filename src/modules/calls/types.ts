/**
 * Frozen B01 contract: provider-neutral call event produced by voice adapters and consumed by
 * the calls module. Changes need an ADR (docs/21-factory-control.md).
 */
export type CallStatus = "in_progress" | "completed" | "failed";
export type Speaker = "caller" | "assistant";

export interface NormalizedTurn {
  seq: number;
  speaker: Speaker;
  startedAt: string | null;
  durationMs: number | null;
  text: string;
}

export interface NormalizedCallEvent {
  provider: "phonic";
  eventType: string;
  /** Provider event creation time (ISO, UTC). Used for precedence. */
  eventAt: string;
  providerConversationId: string;
  providerAgentId: string | null;
  providerProjectId: string | null;
  callerE164: string | null;
  callerWithheld: boolean;
  dialedE164: string | null;
  /** True only for a complete conversation snapshot (replaces transcript turns). */
  full: boolean;
  status: CallStatus;
  startedAt: string | null;
  endedAt: string | null;
  durationSeconds: number | null;
  endedBy: string | null;
  summary: string | null;
  transferredToE164: string | null;
  recordingAvailableAtProvider: boolean;
  turns: NormalizedTurn[];
  /** Lines we could not read: never stored, only checked for refusal and danger words. */
  unread: NormalizedTurn[];
  /** The conversation lists a call to decline_recording: the caller refused the recording (Q88). */
  declineToolCalled: boolean;
}

export const CALL_DISPOSITIONS = [
  "unknown",
  "lead_captured",
  "booked",
  "booking_pending",
  "callback_requested",
  "transferred",
  "info_only",
  "spam",
  "abandoned",
] as const;
export type CallDisposition = (typeof CALL_DISPOSITIONS)[number];

/** `urgent` once the caller reported gas, carbon monoxide or another emergency (calls.urgency; never lowered). */
export type CallUrgency = "normal" | "urgent";

export const FOLLOW_UP_STATUSES = ["none", "needs_action", "done"] as const;
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];
