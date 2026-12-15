import { z } from "zod";
import { formatCents } from "@/modules/billing/money";
import { REFUND_STATES } from "@/modules/billing/types";
import { dollarsToCents } from "@/modules/receptionist/agent-screen";
import { platformMessage, type PlatformFailCode } from "./model";

/** What the platform admin card knows about one setup fee refund: the database's own answer (platform_refund_review). No caller number, summary or transcript. */

const LABELS = ["before_payment", "no_caller_id", "own_number", "details_removed", "no_number_dialled"] as const;
export const LABEL_TEXT: Record<(typeof LABELS)[number], string> = {
  before_payment: "Before payment",
  no_caller_id: "No caller ID",
  own_number: "From the business's own number",
  details_removed: "Details removed",
  no_number_dialled: "No number dialled",
};

const Candidate = z.object({
  id: z.uuid(),
  started_at: z.string(),
  seconds: z.number().int(),
  disposition: z.string(),
  labels: z.array(z.enum(LABELS)),
});

const Review = z.object({
  ok: z.literal(true),
  id: z.uuid(),
  state: z.enum(REFUND_STATES),
  hold_reason: z.string().nullable(),
  amount_cents: z.number().int().min(0),
  paid_at: z.string(),
  window_ends_at: z.string(),
  first_real_call_at: z.string().nullable(),
  first_real_call_seconds: z.number().int().nullable(),
  result: z.enum(["none", "unknown"]),
  complete: z.boolean(),
  facts_key: z.string().min(1),
  undecided: z.number().int().min(0),
  deleted: z.number().int().min(0),
  candidates: z.array(Candidate),
  last_checked_at: z.string().nullable(),
  forwarding_set: z.boolean(),
});
export type RefundReview = z.infer<typeof Review>;
export type RefundCandidate = z.infer<typeof Candidate>;

/** The review, "absent" for a business with no refund row (nothing to show), null for anything unreadable (the card says so). */
export function parseRefundReview(data: unknown): RefundReview | "absent" | null {
  if (z.object({ error: z.literal("not_found") }).safeParse(data).success) return "absent";
  const r = Review.safeParse(data);
  return r.success ? r.data : null;
}

export const STALE_REFUND_TEXT = "Something changed while this page was open. Nothing was saved. Check the latest calls below and decide again.";
/** The words under the card after a refused move. "Check the latest calls" is only true where the move depended on the list. */
export function refundFailText(code: PlatformFailCode, dependsOnList: boolean): string {
  return code === "stale" && dependsOnList ? STALE_REFUND_TEXT : platformMessage(code);
}
/** The most the release action accepts (its own schema: 100,000,000 cents). The database's own limit, what the payment still holds, is checked there. */
const RELEASE_MAX_CENTS = 100_000_000;

/** The Amount to refund field: the same forms the rest of the app takes ("599", "$599", "1,000.50"), or one sentence saying why not. */
export function releaseAmount(text: string): { cents: number; issue: null } | { cents: null; issue: string } {
  const cents = dollarsToCents(text);
  if (cents === null) return { cents: null, issue: "Enter the amount in dollars, such as 599 or 1,000.50." };
  if (cents === 0) return { cents: null, issue: "Enter an amount above $0." };
  if (cents > RELEASE_MAX_CENTS) return { cents: null, issue: `The most you can send back is ${formatCents(RELEASE_MAX_CENTS)}.` };
  return { cents, issue: null };
}

export const MISSING_CALLS_TEXT = "Calls may be missing. Compare with the phone service's own call list before you decide.";

/** The 14 days are over (half open: a call at exactly the end is outside), so the card speaks of them in the past. */
export function windowIsOver(r: Pick<RefundReview, "window_ends_at">, now: number = Date.now()): boolean {
  return Date.parse(r.window_ends_at) <= now;
}

/** "1 m 30 s", "45 s". */
export function lengthText(seconds: number): string {
  return seconds >= 60 ? `${Math.floor(seconds / 60)} m ${seconds % 60} s` : `${seconds} s`;
}

/** The line above the list when it is empty or incomplete. Null when the list speaks for itself. */
export function emptyListText(r: Pick<RefundReview, "result" | "candidates">): string | null {
  if (r.candidates.length > 0) return null;
  return r.result === "none" ? "No calls found in our records." : "No calls to pick, but some calls could not be checked.";
}
