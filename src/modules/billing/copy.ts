import { formatCents, type Rounding } from "./money";
import type { BillingState, OverageMode, RefundState } from "./types";

/**
 * Every sentence the owner reads about billing, in one place. Plain words, sentence case, no dashes, the product name is
 * "oiee". No amount, price, window or count is written here: each comes in from the plan row or the recorded rows.
 *
 * A sentence that states money or makes a promise is marked with a line comment `// OWNER <key>` right above its function,
 * and its key is listed in OWNER_COPY_KEYS (a unit test keeps the two in step). Marked copy waits for the owner's answers
 * to the money boxes before release. The refund is never described as "automatic": a person reviews it
 * (pricing decision, box P4).
 */

export const OWNER_COPY_KEYS = [
  "planTerms",
  "minuteDefinition",
  "roundingRule",
  "alertsLine",
  "overageLine",
  "realCallDefinition",
  "stateNone",
  "stateCollectionPaused",
  "stateEnding",
  "stateGrace",
  "refundEligible",
  "refundEndedLive",
  "refundReview",
  "refundSubmitted",
  "refundSucceeded",
  "refundCanceled",
] as const;

export function formatDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(new Date(iso));
}

export const NOT_CONNECTED_TEXT = "Billing is not connected yet, so you cannot pay here. We will let you know when it is ready.";
export const NOT_CONNECTED_REASON = "Billing is not connected yet.";

// ---------------------------------------------------------------- the meter

export function meterLine(usedMinutes: number, allowanceMinutes: number): string {
  return `${usedMinutes} of ${allowanceMinutes} minutes used this billing period`;
}

export function resetLine(periodEndIso: string, timeZone: string): string {
  return `Your minutes reset on ${formatDay(periodEndIso, timeZone)}.`;
}

// OWNER minuteDefinition
export function minuteDefinition(): string {
  return "A minute counts while our receptionist is on a completed call for you, from answer to hang up, including after it transfers a caller to you. Calls before your plan started do not count.";
}

// OWNER roundingRule
export function roundingRule(rounding: Rounding): string {
  return rounding === "per_call_ceil"
    ? "We round each call up to the next minute and add them up."
    : "We add up the seconds for the whole month and round the total up to the next minute.";
}

function joinPercents(thresholds: readonly number[]): string {
  const parts = thresholds.map((t) => `${t}%`);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// OWNER alertsLine
export function alertsLine(thresholds: readonly number[]): string | null {
  if (thresholds.length === 0) return null;
  const top = Math.max(...thresholds);
  return `We let you know at ${joinPercents(thresholds)} of your minutes. Your receptionist keeps answering after ${top}%.`;
}

// OWNER planTerms
export function planTerms(plan: { allowanceMinutes: number; monthlyCents: number; overageCentsPerMinute: number; overageMode: OverageMode }): string {
  const base = `Your plan includes ${plan.allowanceMinutes} receptionist minutes a month for ${formatCents(plan.monthlyCents)}.`;
  if (plan.overageMode === "off") return `${base} Minutes over that are counted but not charged at this time.`;
  return `${base} Each extra minute is ${formatCents(plan.overageCentsPerMinute)}.`;
}

// OWNER overageLine
export function overageLine(plan: { overageMode: OverageMode }, overageMinutes: number): string | null {
  if (overageMinutes <= 0) return null;
  const noun = overageMinutes === 1 ? "minute" : "minutes";
  return plan.overageMode === "off"
    ? `${overageMinutes} ${noun} over your plan so far. They are not charged at this time.`
    : `${overageMinutes} ${noun} over your plan so far. They are billed after the period ends.`;
}

/** The note on the invoice line for extra minutes. Names the minutes and the period; no amount (Stripe shows it). */
export function overageItemDescription(input: { overageMinutes: number; periodStartIso: string; periodEndIso: string }): string {
  const day = (iso: string) => formatDay(iso, "UTC");
  const noun = input.overageMinutes === 1 ? "minute" : "minutes";
  return `oiee extra receptionist minutes: ${input.overageMinutes} ${noun} over the plan, billing period ${day(input.periodStartIso)} to ${day(input.periodEndIso)}`;
}

// ---------------------------------------------------------------- the plan state

export interface StateCopyInput {
  state: BillingState;
  timeZone: string;
  periodEndIso: string | null;
  graceEndIso: string | null;
  monthlyCents: number;
  setupCents: number;
}

export interface StateCopy {
  title: string;
  body: string;
}

export function stateCopy(i: StateCopyInput): StateCopy {
  const end = i.periodEndIso ? formatDay(i.periodEndIso, i.timeZone) : null;
  switch (i.state) {
    case "none":
      return stateNone(i.monthlyCents, i.setupCents);
    case "incomplete":
      return { title: "Your payment did not finish", body: "Your plan is not active yet. Open billing to finish paying, or contact us." };
    case "active":
      return { title: "Your plan is active", body: end ? `It renews on ${end}.` : "It renews each month." };
    case "collection_paused":
      return stateCollectionPaused();
    case "ending":
      return stateEnding(end);
    case "grace":
      return stateGrace(i.graceEndIso ? formatDay(i.graceEndIso, i.timeZone) : null);
    case "lapsed":
      return {
        title: "Your plan is not active",
        body: "Your payment is overdue or your plan has ended. Update your payment method or contact us.",
      };
  }
}

// OWNER stateNone
function stateNone(monthlyCents: number, setupCents: number): StateCopy {
  const price =
    setupCents > 0
      ? `Your plan is ${formatCents(monthlyCents)} a month plus a one time ${formatCents(setupCents)} setup fee.`
      : `Your plan is ${formatCents(monthlyCents)} a month.`;
  return { title: "You are not subscribed yet", body: price };
}

// OWNER stateCollectionPaused
function stateCollectionPaused(): StateCopy {
  return {
    title: "Billing is paused",
    body: "Payment collection is paused on your plan, so you are not charged until it resumes. Contact us if this is a surprise.",
  };
}

// OWNER stateEnding
function stateEnding(end: string | null): StateCopy {
  return {
    title: "Your plan is ending",
    body: end
      ? `Your plan ends on ${end}.`
      : "Your plan ends at the end of this billing period.",
  };
}

// OWNER stateGrace
function stateGrace(graceEnd: string | null): StateCopy {
  return {
    title: "Your last payment did not go through",
    body: graceEnd
      ? `Update your card by ${graceEnd}.`
      : "Update your card as soon as you can.",
  };
}

// ---------------------------------------------------------------- the setup fee refund (D4), wording from the User cross answer

export interface RefundCopyInput {
  state: RefundState;
  timeZone: string;
  windowEndsAt: string;
  /** The setup fee paid, as recorded on the first payment (no tax). Null when the invoice had no setup line. */
  setupFeeCents: number | null;
  /** What was sent to the bank, as recorded (setup line plus its tax). Used from "submitted" on only. */
  refundCents: number;
  /** First real customer call (ended_live) or when the refund moved (submitted, succeeded). */
  firstCallAt: string | null;
  movedAt: string | null;
  cancelAfterRefund: boolean;
  supportContact: string | null;
}

export interface RefundCopy {
  summary: string;
  detail: string | null;
}

/** Null when no setup fee was paid (nothing to refund, nothing to say). */
export function refundCopy(i: RefundCopyInput): RefundCopy | null {
  switch (i.state) {
    case "not_offered":
      return null;
    case "eligible":
      return refundEligible(i);
    case "ended_live":
      return refundEndedLive(i);
    case "proposed":
    case "approved":
    case "failed":
      return refundReview(i);
    case "held":
      // A held row means a person must look. No amount, no date, no promise.
      return { summary: "We are checking your setup fee refund and will let you know.", detail: null };
    case "submitted":
      return refundSubmitted(i);
    case "succeeded":
      return refundSucceeded(i);
    case "canceled":
      return refundCanceled(i);
  }
}

// OWNER realCallDefinition
export function realCallDefinition(): string {
  return "A person reviews your calls before deciding.";
}

// OWNER refundEligible
function refundEligible(i: RefundCopyInput): RefundCopy {
  const end = formatDay(i.windowEndsAt, i.timeZone);
  const fee = i.setupFeeCents === null ? "setup fee" : `${formatCents(i.setupFeeCents)} setup fee`;
  return {
    summary: `If no real customer call is answered for you by ${end}, we review your account and refund your ${fee}.`,
    detail: realCallDefinition(),
  };
}

// OWNER refundEndedLive
function refundEndedLive(i: RefundCopyInput): RefundCopy {
  const day = i.firstCallAt ? ` came in on ${formatDay(i.firstCallAt, i.timeZone)}, so` : " has come in, so";
  return { summary: `Your first real customer call${day} the setup fee refund no longer applies.`, detail: null };
}

// OWNER refundReview
function refundReview(i: RefundCopyInput): RefundCopy {
  return {
    summary: `Your setup fee refund window ended on ${formatDay(i.windowEndsAt, i.timeZone)}. We are reviewing your setup fee refund and will let you know.`,
    detail: null,
  };
}

// OWNER refundSubmitted
function refundSubmitted(i: RefundCopyInput): RefundCopy {
  const on = i.movedAt ? ` on ${formatDay(i.movedAt, i.timeZone)}` : "";
  return { summary: `We sent a ${formatCents(i.refundCents)} refund${on}. Your bank shows it when it clears.`, detail: null };
}

// OWNER refundSucceeded
function refundSucceeded(i: RefundCopyInput): RefundCopy {
  const on = i.movedAt ? ` on ${formatDay(i.movedAt, i.timeZone)}` : "";
  const keeps = i.cancelAfterRefund ? "" : "Your monthly plan keeps running. ";
  return {
    summary: `We refunded your ${formatCents(i.refundCents)} setup fee${on}.`,
    detail: `${keeps}Banks usually show refunds within 5 to 10 business days.`,
  };
}

// OWNER refundCanceled
function refundCanceled(i: RefundCopyInput): RefundCopy {
  return {
    summary: i.supportContact
      ? `Your setup fee refund was not approved. Contact us at ${i.supportContact}.`
      : "Your setup fee refund was not approved. Contact us if you have questions.",
    detail: null,
  };
}

// ---------------------------------------------------------------- notices on the page

export const CHECKOUT_SUCCESS_NOTICE = "Thank you. Your payment can take a minute to show here.";
export const CHECKOUT_CANCELED_NOTICE = "Checkout was canceled. No plan was started.";
export const LOAD_ERROR_TEXT = "We could not load your billing details. Nothing was changed.";
export const ACTION_ERROR_TEXT = "That did not work. Nothing was changed. Try again in a moment.";
export const PORTAL_OPENING_TEXT = "Opening billing";
export const CHECKOUT_OPENING_TEXT = "Opening checkout";

/** What the owner reads when Checkout or the billing portal refuses. The codes are the route's reason names; no Stripe text. */
export function billingActionError(code: string | null): string {
  switch (code) {
    case "not_configured":
    case "plan_unavailable":
    case "prices_missing":
      return NOT_CONNECTED_REASON;
    case "price_mismatch":
      return "The price is being updated, so checkout is paused. Contact us.";
    case "already_subscribed":
      return "You already have a plan. Use Manage billing to see it.";
    case "no_customer":
      return "There is nothing to manage yet. Subscribe first.";
    case "forbidden":
      return "Only the owner can change billing.";
    default:
      return ACTION_ERROR_TEXT;
  }
}
export const CHECKOUT_RESUME_TEXT = "You already started checkout.";
