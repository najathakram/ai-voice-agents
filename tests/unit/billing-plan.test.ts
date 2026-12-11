import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { includesSetupLine, overageStateAtClose, parsePlanRow, PlanUnavailableError } from "@/modules/billing/plan";

function row(overrides: Record<string, unknown> = {}) {
  return {
    code: "test_plan",
    currency: "usd",
    monthly_price_id: "price_monthly1",
    setup_price_id: "price_setup1",
    portal_configuration_id: null,
    monthly_cents: 1234,
    setup_cents: 777,
    allowance_minutes: 50,
    overage_cents_per_minute: 9,
    alert_thresholds: [100, 80],
    grace_days: 3,
    rounding: "period_ceil",
    min_real_call_seconds: 10,
    refund_window_hours: 336,
    settle_hours: 2,
    refund_mode: "approve",
    auto_approve_after_hours: 72,
    overage_mode: "off",
    cancel_after_refund: false,
    second_setup_fee: false,
    excluded_dispositions: [],
    ...overrides,
  };
}

describe("plan row", () => {
  it("maps snake_case to a typed plan and sorts the alert thresholds", () => {
    const plan = parsePlanRow(row());
    expect(plan.monthlyCents).toBe(1234);
    expect(plan.setupCents).toBe(777);
    expect(plan.alertThresholds).toEqual([80, 100]);
    expect(plan.monthlyPriceId).toBe("price_monthly1");
  });
  it("refuses a row that breaks the contract (bad currency, fractional cents, unknown mode)", () => {
    expect(() => parsePlanRow(row({ currency: "eur" }))).toThrow(PlanUnavailableError);
    expect(() => parsePlanRow(row({ monthly_cents: 12.5 }))).toThrow(PlanUnavailableError);
    expect(() => parsePlanRow(row({ overage_mode: "sometimes" }))).toThrow(PlanUnavailableError);
    expect(() => parsePlanRow(row({ monthly_price_id: "prod_x" }))).toThrow(PlanUnavailableError);
  });
});

describe("no amount is read from code", () => {
  it("a plan with setup 0 and overage_mode off yields no setup line and no overage item", () => {
    const plan = parsePlanRow(row({ setup_cents: 0, overage_mode: "off" }));
    expect(includesSetupLine(plan, { returningTenant: false })).toBe(false);
    expect(overageStateAtClose(plan, 500)).toBe("not_charged");
  });
  it("the setup line follows the plan row and the returning rule", () => {
    const paying = parsePlanRow(row({ setup_cents: 777 }));
    expect(includesSetupLine(paying, { returningTenant: false })).toBe(true);
    expect(includesSetupLine(paying, { returningTenant: true })).toBe(false);
    const again = parsePlanRow(row({ setup_cents: 777, second_setup_fee: true }));
    expect(includesSetupLine(again, { returningTenant: true })).toBe(true);
  });
  it("overage state follows overage_mode and never charges zero", () => {
    expect(overageStateAtClose(parsePlanRow(row({ overage_mode: "review" })), 100)).toBe("awaiting_approval");
    expect(overageStateAtClose(parsePlanRow(row({ overage_mode: "auto" })), 100)).toBe("billing");
    expect(overageStateAtClose(parsePlanRow(row({ overage_mode: "auto" })), 0)).toBe("not_charged");
  });
  it("no billing source file writes the proposed plan amounts", () => {
    const dir = join(process.cwd(), "src", "modules", "billing");
    const offenders: string[] = [];
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const text = readFileSync(join(dir, name), "utf8");
      if (/\b(59900|59_900|29900|29_900)\b/.test(text)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });
});
