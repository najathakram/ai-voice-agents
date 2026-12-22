import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { createServiceClient } from "@/server/supabase-admin";
import type { BillingPlan, OverageState } from "./types";

/**
 * The active plan row is the only source of every amount, window and switch (decision: Design Gate). No amount appears in
 * TypeScript. Server only: the table is readable by platform admins, and this reads it with the service client.
 */
const PriceId = z.string().regex(/^price_[A-Za-z0-9_]+$/).nullable();

const PlanRowSchema = z.object({
  code: z.string().min(1),
  currency: z.literal("usd"),
  monthly_price_id: PriceId,
  setup_price_id: PriceId,
  portal_configuration_id: z.string().regex(/^bpc_[A-Za-z0-9_]+$/).nullable(),
  monthly_cents: z.number().int().min(0),
  setup_cents: z.number().int().min(0),
  allowance_minutes: z.number().int().min(0),
  overage_cents_per_minute: z.number().int().min(0),
  alert_thresholds: z.array(z.number().int().min(1).max(100)),
  grace_days: z.number().int().min(0),
  rounding: z.enum(["period_ceil", "per_call_ceil"]),
  min_real_call_seconds: z.number().int().min(0),
  refund_window_hours: z.number().int().min(1),
  settle_hours: z.number().int().min(0),
  refund_mode: z.enum(["dry_run", "approve", "auto"]),
  auto_approve_after_hours: z.number().int().min(0),
  overage_mode: z.enum(["off", "review", "auto"]),
  cancel_after_refund: z.boolean(),
  second_setup_fee: z.boolean(),
  // A row read before the column exists means no trial.
  trial_days: z.number().int().min(0).max(30).default(0),
  excluded_dispositions: z.array(z.string()),
});

export class PlanUnavailableError extends Error {
  constructor(public readonly reason: "none_active" | "several_active" | "invalid_row" | "read_failed") {
    super(reason);
    this.name = "PlanUnavailableError";
  }
}

/** Validates one raw row (snake_case, as the database returns it) into the typed plan. Throws on a bad row. */
export function parsePlanRow(row: unknown): BillingPlan {
  const parsed = PlanRowSchema.safeParse(row);
  if (!parsed.success) throw new PlanUnavailableError("invalid_row");
  const r = parsed.data;
  return {
    code: r.code,
    currency: r.currency,
    monthlyPriceId: r.monthly_price_id,
    setupPriceId: r.setup_price_id,
    portalConfigurationId: r.portal_configuration_id,
    monthlyCents: r.monthly_cents,
    setupCents: r.setup_cents,
    allowanceMinutes: r.allowance_minutes,
    overageCentsPerMinute: r.overage_cents_per_minute,
    alertThresholds: [...r.alert_thresholds].sort((a, b) => a - b),
    graceDays: r.grace_days,
    rounding: r.rounding,
    minRealCallSeconds: r.min_real_call_seconds,
    refundWindowHours: r.refund_window_hours,
    settleHours: r.settle_hours,
    refundMode: r.refund_mode,
    autoApproveAfterHours: r.auto_approve_after_hours,
    overageMode: r.overage_mode,
    cancelAfterRefund: r.cancel_after_refund,
    secondSetupFee: r.second_setup_fee,
    trialDays: r.trial_days,
    excludedDispositions: r.excluded_dispositions,
  };
}

/** Reads the one active plan. A partial unique index keeps it to at most one; none or several is an error, not a guess. */
export async function getActivePlan(client: SupabaseClient = createServiceClient()): Promise<BillingPlan> {
  const { data, error } = await client.from("billing_plans").select("*").eq("active", true).limit(2);
  if (error) throw new PlanUnavailableError("read_failed");
  if (!data || data.length === 0) throw new PlanUnavailableError("none_active");
  if (data.length > 1) throw new PlanUnavailableError("several_active");
  return parsePlanRow(data[0]);
}

/**
 * Whether Checkout includes the setup line. Nothing is charged for a plan with setup 0, and a returning business pays no
 * second setup fee unless the plan says so (decision: one setup fee per business, ever).
 */
export function includesSetupLine(plan: BillingPlan, opts: { returningTenant: boolean }): boolean {
  if (plan.setupCents === 0) return false;
  if (opts.returningTenant && !plan.secondSetupFee) return false;
  return true;
}

/** The state a closed period starts in, from the plan's overage switch. Nothing to charge is always "not_charged". */
export function overageStateAtClose(
  plan: BillingPlan,
  overageCents: number,
): Extract<OverageState, "not_charged" | "awaiting_approval" | "billing"> {
  if (overageCents <= 0 || plan.overageMode === "off") return "not_charged";
  return plan.overageMode === "review" ? "awaiting_approval" : "billing";
}
