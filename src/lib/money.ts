/**
 * Money in whole cents. The one place a dollar figure becomes cents, so a hand written `* 100` can never
 * move a cent. Copied from RouteFlow packages/pricing (cents.ts and roundMoney); see factory/reuse-register.csv.
 */

/**
 * Rounds a dollar figure to cents, half away from zero. Going through `toFixed(4)` first removes the float
 * noise (`2.135 * 100` is `213.49999999999997`) so the digits the literal means are what get rounded.
 * A non finite input becomes 0; use {@link toCents} when that must fail instead.
 */
export function roundMoney(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  const cents = Math.round(Number((Math.abs(n) * 100).toFixed(4)));
  return (sign * cents) / 100;
}

const DECIMAL = /^\d+(\.\d+)?$/;

/**
 * Dollars to integer cents. Refuses what is not a real price (non finite, empty string, negative) so a bad
 * input fails before it reaches a provider call instead of billing $0. Accepts a numeric string.
 */
export function toCents(dollars: number | string): number {
  // A string must be plain decimal digits: Number() would turn "0x10" into 16 and "1e3" into 1000.
  const n = typeof dollars === "string" ? (DECIMAL.test(dollars.trim()) ? Number(dollars) : NaN) : dollars;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new RangeError(`toCents: not a finite amount: ${String(dollars)}`);
  }
  if (n < 0) throw new RangeError(`toCents: a price cannot be negative: ${n}`);
  const cents = Math.round(roundMoney(n) * 100);
  if (!Number.isSafeInteger(cents)) throw new RangeError(`toCents: amount too large: ${String(dollars)}`);
  return cents;
}

/** Integer cents to a dollar figure. A fraction or non finite input is a bug upstream and throws. */
export function fromCents(cents: number): number {
  if (!Number.isInteger(cents)) {
    throw new RangeError(`fromCents: not whole cents: ${String(cents)}`);
  }
  return roundMoney(cents / 100);
}
