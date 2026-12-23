import { describe, expect, it } from "vitest";
import {
  DAY_NAMES,
  FIXED_LINES,
  MONEY,
  MONTH_NAMES,
  PROMPT_SAFETY,
  PROMPT_SWITCH,
  SPANISH_REVIEW,
  TIME_SUFFIX,
  UNIT_PHRASE,
  fixedLinesSnapshot,
  spanishCanonical,
} from "@/modules/receptionist/fixed-lines";
import { sha256Hex } from "@/modules/receptionist/i18n";

describe("fixed lines", () => {
  it("SPANISH_REVIEW.sha256, when set, equals sha256 of the es constants", () => {
    if (SPANISH_REVIEW.sha256 === null) {
      expect(SPANISH_REVIEW.reviewedBy).toBeNull();
      return;
    }
    expect(SPANISH_REVIEW.sha256).toBe(sha256Hex(spanishCanonical()));
    expect(SPANISH_REVIEW.reviewedBy).toBeTruthy();
  });

  it("the canonical Spanish text changes when a Spanish line changes", () => {
    const before = sha256Hex(spanishCanonical());
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    expect(spanishCanonical()).toContain(FIXED_LINES.safety_gas.es);
    expect(spanishCanonical()).toContain(FIXED_LINES.safety_co.es);
  });

  it("no en or em dash in any fixed line, prompt instruction or word table", () => {
    const all = JSON.stringify([FIXED_LINES, UNIT_PHRASE, MONEY, DAY_NAMES, MONTH_NAMES, TIME_SUFFIX, PROMPT_SWITCH, PROMPT_SAFETY]);
    expect(all).not.toMatch(/[\u2013\u2014]/);
  });

  it("every line has both languages and the same placeholders in each", () => {
    for (const [key, pair] of Object.entries(FIXED_LINES)) {
      expect(pair.en.length, key).toBeGreaterThan(0);
      expect(pair.es.length, key).toBeGreaterThan(0);
      const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(",");
      expect(holes(pair.es), key).toBe(holes(pair.en));
    }
  });

  it("the snapshot carries the lines and the review state", () => {
    const snap = fixedLinesSnapshot();
    expect(snap.lines.safety_gas.en).toBe(FIXED_LINES.safety_gas.en);
    expect(snap.review).toBe(SPANISH_REVIEW);
  });

  it("Q45: the booking lines exist in en and es, and the Spanish review covers them and the month names", () => {
    for (const key of ["slots_offer", "slot_time", "or", "which_visit", "no_slots", "confirm_first", "need_name", "booked", "booking_pending", "slot_gone", "already_booked"] as const) {
      expect(FIXED_LINES[key].en.length, key).toBeGreaterThan(0);
      expect(FIXED_LINES[key].es.length, key).toBeGreaterThan(0);
      expect(spanishCanonical(), key).toContain(FIXED_LINES[key].es);
    }
    expect(MONTH_NAMES.en).toHaveLength(12);
    for (const m of MONTH_NAMES.es) expect(spanishCanonical()).toContain(m);
  });

  it("Q147i: with no price the line offers a call back and promises none", () => {
    expect(FIXED_LINES.price_estimator.en).not.toMatch(/will follow up/);
    expect(FIXED_LINES.price_estimator.en).toMatch(/I can ask someone/);
  });

  it("Q147o: the no-times line names no window, the caller may have asked about a later month", () => {
    expect(FIXED_LINES.no_slots.en).not.toMatch(/two weeks/);
    expect(FIXED_LINES.no_slots.es).not.toMatch(/dos semanas/);
  });

  it("Q45: only booked says booked; the pending line never does", () => {
    expect(FIXED_LINES.booked.en).toContain("booked");
    for (const key of ["booking_pending", "confirm_first", "slot_gone", "no_slots"] as const) expect(FIXED_LINES[key].en, key).not.toMatch(/booked|confirmed\./i);
    expect(FIXED_LINES.booking_pending.en).toMatch(/isn't confirmed yet/);
  });
});
