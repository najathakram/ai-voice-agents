import { isTerminalSubscriptionStatus, type BillingState } from "./types";

/**
 * Pure billing rules that read a subscription's Stripe facts and say what they mean for oiee. `billing_state` is
 * derived here, never stored on tenants (decision: Subscription state). No database, no Stripe, no clock of its own.
 */

export interface BillingStateInput {
  /** One of Stripe's eight subscription statuses. */
  status: string;
  pauseCollection: boolean;
  cancelAtPeriodEnd: boolean;
  /** When the subscription first went past due, as the ledger recorded it; null when not known. */
  pastDueSince: string | Date | null;
}

export interface BillingStateOptions {
  graceDays: number;
  /** A Date or epoch milliseconds. */
  now: Date | number;
}

const MS_PER_DAY = 86_400_000;

function toMillis(value: Date | number | string): number {
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

/**
 * The state for one subscription. A business with no subscription is "none".
 *  - incomplete is never paying; trialing is its own state, "trial", also never paying (nothing has been charged yet).
 *  - Stripe `paused` and pause_collection on an active subscription are "collection_paused": the status can still read
 *    active while invoices are voided, so the flag is read as well as the status (red team F3).
 *  - cancel_at_period_end on a paying subscription is "ending".
 *  - past_due is "grace" for graceDays from pastDueSince, then "lapsed". unpaid and canceled are "lapsed".
 */
export function deriveBillingState(sub: BillingStateInput | null, opts: BillingStateOptions): BillingState {
  if (!sub) return "none";
  switch (sub.status) {
    case "incomplete":
      return "incomplete";
    case "trialing":
      return "trial";
    case "incomplete_expired":
      return "none";
    case "unpaid":
    case "canceled":
      return "lapsed";
    case "paused":
      return "collection_paused";
    case "past_due": {
      // Without a recorded start the grace clock has not begun: it is still grace.
      if (sub.pastDueSince === null) return "grace";
      const start = toMillis(sub.pastDueSince);
      if (!Number.isFinite(start)) return "grace";
      return toMillis(opts.now) < start + opts.graceDays * MS_PER_DAY ? "grace" : "lapsed";
    }
    case "active":
      if (sub.pauseCollection) return "collection_paused";
      return sub.cancelAtPeriodEnd ? "ending" : "active";
    default:
      // A status this code does not know is never counted as paying.
      return "none";
  }
}

/**
 * Whether a state counts as a paying business for the page and for admin metrics. Conservative on purpose: a business in
 * grace has a failed payment and is not counted until it pays; incomplete, collection_paused, lapsed and none never are.
 */
export function countsAsPaying(state: BillingState): boolean {
  return state === "active" || state === "ending";
}

/** The subscription a business is judged by: a live one if any (newest first), else the newest finished one. */
export function currentSubscription<T extends { status: string; created_at: string }>(rows: readonly T[]): T | null {
  const newestFirst = [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return newestFirst.find((r) => !isTerminalSubscriptionStatus(r.status)) ?? newestFirst[0] ?? null;
}

/**
 * The compare-and-set rule of billing_apply_subscription, kept here so a unit test can pin it: an apply whose key is older
 * than the stored one changes nothing; an equal key applies (a re-fetch at the same instant is the same truth).
 * (The database is the judge; this is its readable twin.)
 */
export function isStaleSubscriptionUpdate(storedKey: string | Date, incomingKey: string | Date): boolean {
  return toMillis(storedKey) > toMillis(incomingKey);
}
