/** "Something was wrong with this call" (docs/26, M1). Client-safe: reasons are fixed enums, never free text. */
export const FEEDBACK_REASONS = [
  "wrong_information",
  "promised_something",
  "wrong_price",
  "booking_problem",
  "should_have_transferred",
  "hard_to_understand",
  "other",
] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

export const FEEDBACK_LABEL: Record<FeedbackReason, string> = {
  wrong_information: "It gave wrong information",
  promised_something: "It promised something we do not do",
  wrong_price: "It gave a wrong price",
  booking_problem: "The booking went wrong",
  should_have_transferred: "It should have put the caller through to us",
  hard_to_understand: "It was hard to understand",
  other: "Something else",
};

export function isFeedbackReason(v: unknown): v is FeedbackReason {
  return typeof v === "string" && (FEEDBACK_REASONS as readonly string[]).includes(v);
}

/** The need line on a Today card for a call someone flagged. */
export function feedbackNeedLine(reason: FeedbackReason): string {
  return `Marked wrong: ${FEEDBACK_LABEL[reason]}`;
}
