import type { Lang, PriceRule, PriceUnit, ToolReason } from "@/modules/receptionist/types";

/** The tenant's local calendar date (YYYY-MM-DD) at an instant. */
export function localDate(nowUtc: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(
    nowUtc,
  );
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export type PriceEvaluation =
  | {
      ok: true;
      ruleId: string;
      minCents: number;
      maxCents: number;
      unit: PriceUnit;
      label: string;
      assumptions: string | null;
    }
  | { ok: false; reason: Extract<ToolReason, "no_rule" | "unapproved" | "out_of_date" | "out_of_bounds" | "no_translation" | "needs_info"> };

/**
 * The approved price for a service, or the reason there is none. Integer cents only.
 * The quantity is used only to check the rule's min and max quantity; it is never multiplied (money box M1).
 * For Spanish the rule must carry `labelEs` and, when it has assumptions, `assumptionsEs`.
 */
export function evaluatePrice(
  rules: readonly PriceRule[],
  serviceKey: string,
  quantity: number | null | undefined,
  nowUtc: Date,
  tenantTimezone: string,
  lang: Lang = "en",
): PriceEvaluation {
  const forService = rules.filter((r) => r.serviceKey === serviceKey);
  if (forService.length === 0) return { ok: false, reason: "no_rule" };

  const approved = forService.filter((r) => r.status === "approved");
  if (approved.length === 0) return { ok: false, reason: "unapproved" };

  const today = localDate(nowUtc, tenantTimezone);
  const inDate = approved.filter((r) => r.validFrom <= today && (r.validTo === null || today <= r.validTo));
  if (inDate.length === 0) return { ok: false, reason: "out_of_date" };

  // No quantity and more than one size band in date: which band applies is unknown, and the newest start date must not choose
  // one. No figure is given; the caller is asked for the quantity (reason needs_info).
  const bands = new Set(inDate.map((r) => `${r.minQuantity}-${r.maxQuantity}`));
  if ((quantity === null || quantity === undefined) && bands.size > 1) return { ok: false, reason: "needs_info" };

  const inBounds = inDate.filter((r) => {
    if (quantity === null || quantity === undefined) return true;
    if (r.minQuantity !== null && quantity < r.minQuantity) return false;
    if (r.maxQuantity !== null && quantity > r.maxQuantity) return false;
    return true;
  });
  if (inBounds.length === 0) return { ok: false, reason: "out_of_bounds" };

  // Newest start date wins; two rules with the same start date and different prices cannot be quoted.
  const sorted = [...inBounds].sort((a, b) => (a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : 0));
  const rule = sorted[0]!;
  const tied = sorted.filter((r) => r.validFrom === rule.validFrom);
  if (tied.some((r) => r.minCents !== rule.minCents || r.maxCents !== rule.maxCents || r.unit !== rule.unit)) {
    return { ok: false, reason: "no_rule" };
  }
  if (!Number.isInteger(rule.minCents) || !Number.isInteger(rule.maxCents) || rule.minCents > rule.maxCents || rule.minCents < 0) {
    return { ok: false, reason: "no_rule" };
  }

  if (lang === "es") {
    if (!rule.labelEs || (rule.assumptions && !rule.assumptionsEs)) return { ok: false, reason: "no_translation" };
    return {
      ok: true,
      ruleId: rule.id,
      minCents: rule.minCents,
      maxCents: rule.maxCents,
      unit: rule.unit,
      label: rule.labelEs,
      assumptions: rule.assumptions ? rule.assumptionsEs : null,
    };
  }
  return {
    ok: true,
    ruleId: rule.id,
    minCents: rule.minCents,
    maxCents: rule.maxCents,
    unit: rule.unit,
    label: rule.label,
    assumptions: rule.assumptions,
  };
}
