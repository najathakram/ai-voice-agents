import { afterEach, describe, expect, it } from "vitest";
import { DAY_NAMES, FIXED_LINES, MONEY, PROMPT_SAFETY, PROMPT_SWITCH, TIME_SUFFIX, UNIT_PHRASE, SPANISH_REVIEW, spanishCanonical } from "@/modules/receptionist/fixed-lines";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { hoursSentence, line, moneyText, priceSentence, spanishAllowed, timeText } from "@/modules/receptionist/say";
import { LANGS, PRICE_UNITS } from "@/modules/receptionist/types";

describe("moneyText", () => {
  it("never rounds and never uses a group separator", () => {
    expect(moneyText(150000, "en")).toBe("1500 dollars");
    expect(moneyText(150000, "es")).toBe("1500 dólares");
    expect(moneyText(19999, "en")).toBe("199 dollars and 99 cents");
    expect(moneyText(19999, "es")).toBe("199 dólares con 99 centavos");
    expect(moneyText(5, "en")).toBe("0 dollars and 5 cents");
    expect(moneyText(12345678, "en")).toBe("123456 dollars and 78 cents");
  });
});

describe("priceSentence", () => {
  it("es range 150000 to 450000 cents per visit", () => {
    const s = priceSentence("es", 150000, 450000, "visit", null);
    expect(s).toBe("El precio aprobado es de 1500 a 4500 dólares por visita.");
    expect(s).not.toMatch(/[.,]\d{3}/); // no 1.500 or 1,500
  });
  it("en range", () => {
    expect(priceSentence("en", 150000, 450000, "visit", null)).toBe("The approved price is 1500 to 4500 dollars per visit.");
  });
  it("19999 cents is 199 dollars and 99 cents, not 200", () => {
    expect(priceSentence("en", 19999, 19999, "job", null)).toBe("The approved price is 199 dollars and 99 cents per job.");
    expect(priceSentence("es", 19999, 19999, "job", null)).toBe("El precio aprobado es 199 dólares con 99 centavos por trabajo.");
  });
  it("min equal to max says one figure", () => {
    expect(priceSentence("en", 25000, 25000, "hour", null)).toBe("The approved price is 250 dollars per hour.");
  });
  it("a range with cents keeps both amounts complete", () => {
    expect(priceSentence("en", 19999, 29999, "job", null)).toBe(
      "The approved price is 199 dollars and 99 cents to 299 dollars and 99 cents per job.",
    );
    expect(priceSentence("en", 10000, 29999, "job", null)).toBe("The approved price is 100 to 299 dollars and 99 cents per job.");
  });
  it("adds the assumptions sentence", () => {
    expect(priceSentence("en", 400, 600, "sq_ft", "a standard slab.")).toBe(
      "The approved price is 4 to 6 dollars per square foot. That assumes a standard slab.",
    );
    expect(priceSentence("es", 400, 600, "sq_ft", "una losa estándar")).toBe(
      "El precio aprobado es de 4 a 6 dólares por pie cuadrado. Eso supone una losa estándar.",
    );
  });
  it("blank assumptions add nothing", () => {
    expect(priceSentence("en", 400, 600, "job", "  ")).toBe("The approved price is 4 to 6 dollars per job.");
  });
});

describe("hours wording", () => {
  it("times", () => {
    expect(timeText("09:30:00", "en")).toBe("9:30 am");
    expect(timeText("14:00", "en")).toBe("2 pm");
    expect(timeText("00:15", "en")).toBe("12:15 am");
    expect(timeText("12:00", "en")).toBe("12 pm");
    expect(timeText("09:30:00", "es")).toBe("9:30 de la mañana");
    expect(timeText("14:00", "es")).toBe("2 de la tarde");
    expect(timeText("20:00", "es")).toBe("8 de la noche");
    expect(timeText("18:59", "es")).toBe("6:59 de la tarde");
  });
  it("open and closed days in both languages", () => {
    expect(hoursSentence("en", 1, { opens: "08:00:00", closes: "17:30:00" })).toBe("We are open Monday from 8 am to 5:30 pm.");
    expect(hoursSentence("es", 1, { opens: "08:00:00", closes: "17:30:00" })).toBe("Abrimos el lunes de 8 de la mañana a 5:30 de la tarde.");
    expect(hoursSentence("en", 0, null)).toBe("We are closed on Sunday.");
    expect(hoursSentence("es", 6, null)).toBe("Cerramos el sábado.");
  });
});

describe("fixed wording", () => {
  const pairs: [string, Record<string, string>][] = [
    ...Object.entries(FIXED_LINES),
    ...PRICE_UNITS.map((u): [string, Record<string, string>] => [`unit.${u}`, UNIT_PHRASE[u]]),
    ...Object.entries(MONEY),
  ];
  it("every line, unit and money template has en and es", () => {
    for (const [name, p] of pairs) for (const l of LANGS) expect(p[l]?.trim().length, `${name}.${l}`).toBeGreaterThan(0);
    for (const l of LANGS) {
      expect(DAY_NAMES[l]).toHaveLength(7);
      DAY_NAMES[l].forEach((d) => expect(d.length).toBeGreaterThan(0));
    }
  });
  it("every template uses the same placeholders in en and es", () => {
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const [name, p] of pairs) expect(holes(p.es!), name).toBe(holes(p.en!));
  });
  it("no en or em dash in any fixed line or template", () => {
    const all = [
      ...pairs.flatMap(([, p]) => Object.values(p)),
      ...DAY_NAMES.en,
      ...DAY_NAMES.es,
      ...Object.values(TIME_SUFFIX.en),
      ...Object.values(TIME_SUFFIX.es),
      PROMPT_SWITCH,
      PROMPT_SAFETY,
    ];
    for (const s of all) expect(s).not.toMatch(/[\u2013\u2014]/);
  });
  it("spoken output has no dash either", () => {
    for (const l of LANGS) {
      expect(priceSentence(l, 150000, 450000, "linear_ft", "x")).not.toMatch(/[\u2013\u2014]/);
      expect(hoursSentence(l, 3, { opens: "08:00", closes: "17:00" })).not.toMatch(/[\u2013\u2014]/);
    }
  });
});

describe("money edge cases", () => {
  it("says one dollar and one cent in the singular", () => {
    expect(moneyText(100, "en")).toBe("1 dollar");
    expect(moneyText(101, "en")).toBe("1 dollar and 1 cent");
    expect(moneyText(102, "en")).toBe("1 dollar and 2 cents");
    expect(moneyText(100, "es")).toBe("1 dólar");
    expect(moneyText(101, "es")).toBe("1 dólar con 1 centavo");
    expect(moneyText(200, "en")).toBe("2 dollars");
  });
  it("refuses an amount that is not a non-negative integer number of cents", () => {
    for (const bad of [-100, 100.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => moneyText(bad, "en")).toThrow(RangeError);
    expect(() => priceSentence("en", 100, 150.5, "job", null)).toThrow(RangeError);
  });
});

describe("Spanish fixed text is spoken only after review", () => {
  const saved = { ...SPANISH_REVIEW };
  afterEach(() => Object.assign(SPANISH_REVIEW, saved));

  it("while unreviewed, line() gives the English line for es", () => {
    expect(spanishAllowed()).toBe(false);
    for (const key of Object.keys(FIXED_LINES) as (keyof typeof FIXED_LINES)[]) {
      expect(line(key, "es")).toBe(FIXED_LINES[key].en);
      expect(line(key, "es")).not.toBe(FIXED_LINES[key].es);
    }
  });
  it("a named reviewer with a stale hash does not let es through", () => {
    Object.assign(SPANISH_REVIEW, { reviewedBy: "Test Person", sha256: "0".repeat(64) });
    expect(line("fallback", "es")).toBe(FIXED_LINES.fallback.en);
  });
  it("a named reviewer and the matching hash let es through", () => {
    Object.assign(SPANISH_REVIEW, { reviewedBy: "Test Person", reviewedAt: "2026-12-12T00:00:00Z", sha256: sha256Hex(spanishCanonical()) });
    expect(spanishAllowed()).toBe(true);
    expect(line("fallback", "es")).toBe(FIXED_LINES.fallback.es);
    expect(line("fallback", "en")).toBe(FIXED_LINES.fallback.en);
  });
});
