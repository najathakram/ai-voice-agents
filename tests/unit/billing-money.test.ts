import { describe, expect, it } from "vitest";
import {
  billableMinutes,
  billableMinutesForCalls,
  callBillableSeconds,
  formatCents,
  overageCents,
  overageMinutes,
  periodFigures,
} from "@/modules/billing/money";

// Plan terms used only as test inputs: the real figures live in the billing_plans row.
const ALLOWANCE = 1000;
const RATE = 25;

describe("period rounding (period_ceil)", () => {
  it("60,001 seconds on a 1,000 minute plan bills 1 overage minute at 25 cents", () => {
    const f = periodFigures(60_001, ALLOWANCE, RATE);
    expect(f.usedMinutes).toBe(1001);
    expect(f.overageMinutes).toBe(1);
    expect(f.overageCents).toBe(25);
    expect(Number.isInteger(f.overageCents)).toBe(true);
  });
  it("exactly 60,000 seconds bills nothing", () => {
    const f = periodFigures(60_000, ALLOWANCE, RATE);
    expect(f).toEqual({ usedMinutes: 1000, overageMinutes: 0, overageCents: 0 });
  });
  it("one second over the allowance bills a whole minute, never a fraction of cents", () => {
    expect(periodFigures(60_001, ALLOWANCE, 33).overageCents).toBe(33);
  });
  it("overage is never below zero, even with a negative adjustment total", () => {
    expect(periodFigures(-500, ALLOWANCE, RATE)).toEqual({ usedMinutes: 0, overageMinutes: 0, overageCents: 0 });
    expect(overageMinutes(10, ALLOWANCE)).toBe(0);
  });
  it("rounds the TOTAL once: many short calls do not each round up", () => {
    const calls = [30, 30, 30, 30]; // 120 s = 2 minutes
    expect(billableMinutesForCalls(calls, "period_ceil")).toBe(2);
  });
});

describe("per call rounding (per_call_ceil)", () => {
  it("3 calls of 61 seconds bill 6 minutes", () => {
    expect(billableMinutesForCalls([61, 61, 61], "per_call_ceil")).toBe(6);
  });
  it("the same 3 calls under period_ceil bill 4 minutes", () => {
    expect(billableMinutesForCalls([61, 61, 61], "period_ceil")).toBe(4);
  });
  it("a call of 0 seconds adds nothing and an exact minute stays one minute", () => {
    expect(callBillableSeconds(0, "per_call_ceil")).toBe(0);
    expect(callBillableSeconds(60, "per_call_ceil")).toBe(60);
    expect(callBillableSeconds(61, "per_call_ceil")).toBe(120);
  });
  it("displayed minutes equal charged minutes in both modes (one function feeds both)", () => {
    for (const mode of ["period_ceil", "per_call_ceil"] as const) {
      const calls = [59, 61, 120, 1];
      const stored = calls.reduce((sum, s) => sum + callBillableSeconds(s, mode), 0);
      const shown = periodFigures(stored, 2, RATE);
      expect(shown.usedMinutes).toBe(billableMinutesForCalls(calls, mode));
      expect(shown.overageMinutes).toBe(overageMinutes(billableMinutesForCalls(calls, mode), 2));
      expect(shown.overageCents).toBe(overageCents(shown.overageMinutes, RATE));
    }
  });
});

describe("integer discipline", () => {
  it("rejects fractions and negatives instead of rounding them quietly", () => {
    expect(() => billableMinutes(1.5)).toThrow(RangeError);
    expect(() => callBillableSeconds(-1, "period_ceil")).toThrow(RangeError);
    expect(() => overageCents(1, 0.25)).toThrow(RangeError);
  });
});

describe("formatCents", () => {
  it("formats whole cents without floating point", () => {
    expect(formatCents(0)).toBe("$0.00");
    expect(formatCents(5)).toBe("$0.05");
    expect(formatCents(25)).toBe("$0.25");
    expect(formatCents(59_900)).toBe("$599.00");
    expect(formatCents(123_456_789)).toBe("$1,234,567.89");
    expect(formatCents(-250)).toBe("-$2.50");
  });
  it("refuses a fractional amount", () => {
    expect(() => formatCents(10.5)).toThrow(RangeError);
  });
});
