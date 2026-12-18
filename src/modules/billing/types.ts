import type { Rounding } from "./money";

/**
 * Whether a payment row means the business has paid: some of it is kept. A first payment refunded IN FULL means the
 * business never paid (owner ruling 2026-12-18, Q98); a partial refund changes nothing. Mirrors `private.tenant_may_spend`
 * (migration 20261218090000); the rows stay either way, because refund bookkeeping reads "a payment row exists".
 */
export const PAYMENT_COLUMNS = "amount_captured_cents, amount_refunded_cents";
export function countsAsPaid(p: { amount_captured_cents: number; amount_refunded_cents: number }): boolean {
  return p.amount_refunded_cents < p.amount_captured_cents;
}

/** Stripe's eight subscription statuses (stripe-facts 8). */
export const SUBSCRIPTION_STATUSES = [
  "trialing",
  "active",
  "incomplete",
  "incomplete_expired",
  "past_due",
  "canceled",
  "unpaid",
  "paused",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** A subscription in one of these states is finished: Checkout may start a new one. */
export const TERMINAL_SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["canceled", "incomplete_expired"];

export function isTerminalSubscriptionStatus(status: string): boolean {
  return (TERMINAL_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

/** Derived, never stored on tenants (decision: Subscription state). */
export type BillingState = "none" | "incomplete" | "trial" | "active" | "collection_paused" | "ending" | "grace" | "lapsed";

export const REFUND_STATES = [
  "eligible",
  "ended_live",
  "proposed",
  "approved",
  "submitted",
  "succeeded",
  "failed",
  "canceled",
  "held",
  "not_offered",
] as const;
export type RefundState = (typeof REFUND_STATES)[number];

export const HOLD_REASONS = [
  "setup_line_missing",
  "setup_mismatch",
  "already_refunded",
  "disputed",
  "amount_too_large",
  "charge_missing",
  "manual",
] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

export const OVERAGE_STATES = [
  "open",
  "not_charged",
  "awaiting_approval",
  "billing",
  "billed",
  "void",
  "final_review",
] as const;
export type OverageState = (typeof OVERAGE_STATES)[number];

export type RefundMode = "dry_run" | "approve" | "auto";
export type OverageMode = "off" | "review" | "auto";

/** The answer of the seam private.first_real_call (S8 replaces its body). "unknown" never auto-approves. */
export type FirstRealCall = "live" | "none" | "unknown";

/** The active plan row, camelCase. Every amount, window and switch comes from here, never from code. */
export interface BillingPlan {
  code: string;
  currency: "usd";
  monthlyPriceId: string | null;
  setupPriceId: string | null;
  portalConfigurationId: string | null;
  monthlyCents: number;
  setupCents: number;
  allowanceMinutes: number;
  overageCentsPerMinute: number;
  alertThresholds: number[];
  graceDays: number;
  rounding: Rounding;
  minRealCallSeconds: number;
  refundWindowHours: number;
  settleHours: number;
  refundMode: RefundMode;
  autoApproveAfterHours: number;
  overageMode: OverageMode;
  cancelAfterRefund: boolean;
  secondSetupFee: boolean;
  /** Days of Stripe trial a first Checkout gets; 0 is no trial. */
  trialDays: number;
  excludedDispositions: string[];
}

export interface BillingCustomerRow {
  id: string;
  tenant_id: string;
  stripe_customer_id: string;
  checkout_setup_cents: number | null;
  checkout_recorded_at: string | null;
  created_at: string;
}

export interface BillingSubscriptionRow {
  id: string;
  tenant_id: string;
  customer_id: string;
  stripe_subscription_id: string;
  plan_code: string;
  status: SubscriptionStatus;
  pause_collection: boolean;
  cancel_at_period_end: boolean;
  current_period_start: string | null;
  current_period_end: string | null;
  canceled_at: string | null;
  past_due_since: string | null;
  stripe_updated_at: string;
  synced_at: string;
  usage_start_at: string | null;
  usage_cursor_at: string | null;
  usage_cursor_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface BillingPaymentRow {
  id: string;
  tenant_id: string;
  subscription_id: string;
  stripe_invoice_id: string;
  payment_intent_id: string | null;
  charge_id: string | null;
  currency: string;
  setup_line_cents: number | null;
  setup_tax_cents: number;
  amount_captured_cents: number;
  amount_refunded_cents: number;
  paid_at: string;
  disputed: boolean;
}

export interface UsagePeriodRow {
  id: string;
  tenant_id: string;
  subscription_id: string;
  period_start: string;
  period_end: string;
  plan_code: string;
  allowance_minutes: number;
  overage_cents_per_minute: number;
  rounding: Rounding;
  excluded_dispositions: string[];
  used_seconds: number;
  alert_sent: Record<string, string>;
  closed_at: string | null;
  overage_minutes: number | null;
  overage_cents: number | null;
  overage_state: OverageState;
  stripe_invoice_item_id: string | null;
  stripe_invoice_id: string | null;
}

export interface UsageEntryRow {
  id: string;
  tenant_id: string;
  period_id: string;
  call_id: string;
  kind: "call" | "adjustment";
  billable_seconds: number;
  created_at: string;
}

export interface SetupFeeRefundRow {
  id: string;
  tenant_id: string;
  payment_id: string;
  state: RefundState;
  window_ends_at: string;
  first_real_call_id: string | null;
  evidence: Record<string, unknown>;
  amount_cents: number;
  /** "setup_line": from the invoice. "admin": a platform admin released a held row and set the amount. */
  amount_source: "setup_line" | "admin";
  hold_reason: HoldReason | null;
  stripe_refund_id: string | null;
  idempotency_key: string;
  proposed_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
}
