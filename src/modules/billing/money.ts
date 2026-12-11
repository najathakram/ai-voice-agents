/**
 * The ONE rounding function set for billing. The Billing page, the usage alerts and the overage charge all call these,
 * so what a person is shown is what is charged. Integer arithmetic only: money is whole cents, time is whole seconds.
 * The SQL in 20261212050000_billing.sql re-derives the same figures and refuses a mismatch when a period closes.
 */

export type Rounding = "period_ceil" | "per_call_ceil";

export const SECONDS_PER_MINUTE = 60;

function assertWhole(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a whole number of zero or more`);
  }
}

/**
 * Seconds one call adds to the meter. period_ceil keeps the exact seconds (the total is rounded once);
 * per_call_ceil rounds each call up to the next whole minute.
 */
export function callBillableSeconds(durationSeconds: number, rounding: Rounding): number {
  assertWhole("durationSeconds", durationSeconds);
  if (rounding === "per_call_ceil") return Math.ceil(durationSeconds / SECONDS_PER_MINUTE) * SECONDS_PER_MINUTE;
  return durationSeconds;
}

/** Whole minutes for a total of billable seconds, rounded up once. Used for both rounding modes. */
export function billableMinutes(totalBillableSeconds: number): number {
  assertWhole("totalBillableSeconds", totalBillableSeconds);
  return Math.ceil(totalBillableSeconds / SECONDS_PER_MINUTE);
}

/** Minutes for a list of calls under a rounding mode. */
export function billableMinutesForCalls(callSeconds: readonly number[], rounding: Rounding): number {
  let total = 0;
  for (const s of callSeconds) total += callBillableSeconds(s, rounding);
  return billableMinutes(total);
}

export function overageMinutes(usedMinutes: number, allowanceMinutes: number): number {
  assertWhole("usedMinutes", usedMinutes);
  assertWhole("allowanceMinutes", allowanceMinutes);
  return Math.max(0, usedMinutes - allowanceMinutes);
}

export function overageCents(overMinutes: number, centsPerMinute: number): number {
  assertWhole("overMinutes", overMinutes);
  assertWhole("centsPerMinute", centsPerMinute);
  const cents = overMinutes * centsPerMinute;
  if (!Number.isSafeInteger(cents)) throw new RangeError("overage is too large");
  return cents;
}

export interface PeriodFigures {
  usedMinutes: number;
  overageMinutes: number;
  overageCents: number;
}

/** Everything a period shows and charges, from its stored seconds and the plan terms snapshotted at open. */
export function periodFigures(
  usedBillableSeconds: number,
  allowanceMinutes: number,
  centsPerMinute: number,
): PeriodFigures {
  // A negative stored total (adjustments only) shows and charges as zero.
  const used = billableMinutes(Math.max(0, usedBillableSeconds));
  const over = overageMinutes(used, allowanceMinutes);
  return { usedMinutes: used, overageMinutes: over, overageCents: overageCents(over, centsPerMinute) };
}

/** "$599.00" from whole cents, without floating point. USD only (the plan row allows nothing else). */
export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError("cents must be a whole number");
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100);
  const rest = abs % 100;
  const grouped = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}$${grouped}.${String(rest).padStart(2, "0")}`;
}
