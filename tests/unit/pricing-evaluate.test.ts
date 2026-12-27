import { describe, expect, it } from "vitest";
import { evaluatePrice, localDate } from "@/modules/pricing/evaluate";
import { priceSentence } from "@/modules/receptionist/say";
import type { PriceRule } from "@/modules/receptionist/types";

const LA = "America/Los_Angeles";

function rule(over: Partial<PriceRule> = {}): PriceRule {
  return {
    id: "r1",
    serviceKey: "drain",
    label: "Drain cleaning",
    labelEs: "Limpieza de drenajes",
    unit: "visit",
    minCents: 15000,
    maxCents: 45000,
    minQuantity: null,
    maxQuantity: null,
    assumptions: null,
    assumptionsEs: null,
    validFrom: "2026-01-01",
    validTo: null,
    status: "approved",
    ...over,
  };
}

const at = (iso: string) => new Date(iso);

describe("evaluatePrice", () => {
  it("returns the approved range in integer cents", () => {
    const r = evaluatePrice([rule()], "drain", undefined, at("2026-06-01T18:00:00Z"), LA);
    expect(r).toMatchObject({ ok: true, minCents: 15000, maxCents: 45000, unit: "visit", label: "Drain cleaning" });
  });

  it("valid_to is inclusive in the tenant's timezone", () => {
    const rules = [rule({ validTo: "2026-12-31" })];
    // 2027-01-01 05:00 UTC is still 21:00 on Dec 31 in Los Angeles.
    expect(evaluatePrice(rules, "drain", null, at("2027-01-01T05:00:00Z"), LA).ok).toBe(true);
    // 09:00 UTC is 01:00 on Jan 1 in Los Angeles.
    expect(evaluatePrice(rules, "drain", null, at("2027-01-01T09:00:00Z"), LA)).toEqual({ ok: false, reason: "out_of_date" });
  });

  it("valid_from is inclusive in the tenant's timezone", () => {
    const rules = [rule({ validFrom: "2026-07-01" })];
    expect(evaluatePrice(rules, "drain", null, at("2026-07-01T06:59:00Z"), LA)).toEqual({ ok: false, reason: "out_of_date" });
    expect(evaluatePrice(rules, "drain", null, at("2026-07-01T07:00:00Z"), LA).ok).toBe(true);
  });

  it("a quantity outside min..max is out_of_bounds, inside (and on the edges) is fine", () => {
    const rules = [rule({ unit: "sq_ft", minQuantity: 10, maxQuantity: 100 })];
    const now = at("2026-06-01T18:00:00Z");
    expect(evaluatePrice(rules, "drain", 9, now, LA)).toEqual({ ok: false, reason: "out_of_bounds" });
    expect(evaluatePrice(rules, "drain", 101, now, LA)).toEqual({ ok: false, reason: "out_of_bounds" });
    expect(evaluatePrice(rules, "drain", 10, now, LA).ok).toBe(true);
    expect(evaluatePrice(rules, "drain", 100, now, LA).ok).toBe(true);
  });

  it("a draft or retired rule is unapproved", () => {
    const now = at("2026-06-01T18:00:00Z");
    expect(evaluatePrice([rule({ status: "draft" })], "drain", null, now, LA)).toEqual({ ok: false, reason: "unapproved" });
    expect(evaluatePrice([rule({ status: "retired" })], "drain", null, now, LA)).toEqual({ ok: false, reason: "unapproved" });
  });

  it("no rule for the service is no_rule", () => {
    expect(evaluatePrice([rule()], "roof", null, at("2026-06-01T18:00:00Z"), LA)).toEqual({ ok: false, reason: "no_rule" });
  });

  it("the quantity is never multiplied into the price", () => {
    const rules = [rule({ unit: "sq_ft", minCents: 400, maxCents: 600, minQuantity: 1, maxQuantity: 5000 })];
    const r = evaluatePrice(rules, "drain", 800, at("2026-06-01T18:00:00Z"), LA);
    expect(r).toMatchObject({ ok: true, minCents: 400, maxCents: 600 });
  });

  // Heard by a caller who said "three of them": the words must not sound like the total for all three.
  it("a per job price asked for a quantity of 3 is still said per job", () => {
    const r = evaluatePrice([rule({ unit: "job", minCents: 120000, maxCents: 180000, maxQuantity: 10 })], "drain", 3, at("2026-06-01T18:00:00Z"), LA);
    expect(r.ok && priceSentence("en", r.label, r.minCents, r.maxCents, r.unit, r.assumptions)).toBe("For Drain cleaning, it's 1200 to 1800 dollars per job.");
  });

  it("the newest start date wins when two approved rules are valid", () => {
    const rules = [rule({ id: "old", minCents: 100, maxCents: 200 }), rule({ id: "new", validFrom: "2026-05-01", minCents: 300, maxCents: 400 })];
    expect(evaluatePrice(rules, "drain", null, at("2026-06-01T18:00:00Z"), LA)).toMatchObject({ ruleId: "new", minCents: 300 });
  });

  it("two rules with the same start date and different prices cannot be quoted", () => {
    const rules = [rule({ id: "a" }), rule({ id: "b", minCents: 1, maxCents: 2 })];
    expect(evaluatePrice(rules, "drain", null, at("2026-06-01T18:00:00Z"), LA)).toEqual({ ok: false, reason: "no_rule" });
  });

  it("a price that is not an integer number of cents is refused", () => {
    expect(evaluatePrice([rule({ minCents: 100.5 })], "drain", null, at("2026-06-01T18:00:00Z"), LA)).toEqual({ ok: false, reason: "no_rule" });
  });

  describe("Spanish", () => {
    const now = at("2026-06-01T18:00:00Z");
    it("needs label_es", () => {
      expect(evaluatePrice([rule({ labelEs: null })], "drain", null, now, LA, "es")).toEqual({ ok: false, reason: "no_translation" });
    });
    it("needs assumptions_es when assumptions is set", () => {
      const rules = [rule({ assumptions: "a standard drain", assumptionsEs: null })];
      expect(evaluatePrice(rules, "drain", null, now, LA, "es")).toEqual({ ok: false, reason: "no_translation" });
      expect(evaluatePrice(rules, "drain", null, now, LA, "en").ok).toBe(true);
    });
    it("serves the Spanish label and assumptions when both exist", () => {
      const rules = [rule({ assumptions: "a standard drain", assumptionsEs: "un drenaje estándar" })];
      expect(evaluatePrice(rules, "drain", null, now, LA, "es")).toMatchObject({
        ok: true,
        label: "Limpieza de drenajes",
        assumptions: "un drenaje estándar",
      });
    });
    it("does not need assumptions_es when there are no assumptions", () => {
      expect(evaluatePrice([rule()], "drain", null, now, LA, "es")).toMatchObject({ ok: true, assumptions: null });
    });
  });
});

describe("localDate", () => {
  it("is the tenant's calendar date", () => {
    expect(localDate(at("2027-01-01T05:00:00Z"), LA)).toBe("2026-12-31");
    expect(localDate(at("2027-01-01T05:00:00Z"), "Asia/Tokyo")).toBe("2027-01-01");
  });
});

describe("evaluatePrice: size bands without a quantity (F8)", () => {
  const now = at("2026-12-01T18:00:00Z");
  const tiers = [
    rule({ id: "t1", unit: "job", minCents: 10000, maxCents: 10000, minQuantity: 1, maxQuantity: 10, validFrom: "2026-01-01" }),
    rule({ id: "t2", unit: "job", minCents: 8000, maxCents: 8000, minQuantity: 11, maxQuantity: 50, validFrom: "2026-06-01" }),
  ];

  it("no quantity and two bands: no figure, the caller is asked for the quantity (the newest band is not quoted)", () => {
    expect(evaluatePrice(tiers, "drain", undefined, now, LA)).toEqual({ ok: false, reason: "needs_info" });
    expect(evaluatePrice(tiers, "drain", null, now, LA)).toEqual({ ok: false, reason: "needs_info" });
  });

  it("a quantity picks its own band", () => {
    expect(evaluatePrice(tiers, "drain", 2, now, LA)).toMatchObject({ ok: true, minCents: 10000 });
    expect(evaluatePrice(tiers, "drain", 20, now, LA)).toMatchObject({ ok: true, minCents: 8000 });
  });

  it("one band, or bands where only one is in date, is still quoted without a quantity", () => {
    expect(evaluatePrice([tiers[0]!], "drain", undefined, now, LA)).toMatchObject({ ok: true, minCents: 10000 });
    const expired = [{ ...tiers[0]!, validTo: "2026-09-30" }, tiers[1]!];
    expect(evaluatePrice(expired, "drain", undefined, now, LA)).toMatchObject({ ok: true, minCents: 8000 });
  });

  it("a band beside a rule with no bounds is also not guessed", () => {
    const base = rule({ id: "b", minCents: 12000, maxCents: 12000, validFrom: "2026-09-01" });
    expect(evaluatePrice([tiers[0]!, base], "drain", undefined, now, LA)).toEqual({ ok: false, reason: "needs_info" });
  });
});
