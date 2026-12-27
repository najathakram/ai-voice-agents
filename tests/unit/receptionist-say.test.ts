import { afterEach, describe, expect, it } from "vitest";
import { DAY_NAMES, FIXED_LINES, MONEY, PROMPT_SAFETY, PROMPT_SWITCH, TIME_SUFFIX, UNIT_PHRASE, SPANISH_REVIEW, spanishCanonical } from "@/modules/receptionist/fixed-lines";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { fillLine, hoursSentence, line, listText, moneyText, offerText, priceSentence, slotSay, spanishAllowed, timeText } from "@/modules/receptionist/say";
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
    const s = priceSentence("es", "Ajuste", 150000, 450000, "visit", null);
    expect(s).toBe("Para Ajuste, cuesta de 1500 a 4500 dólares por visita.");
    expect(s).not.toMatch(/[.,]\d{3}/); // no 1.500 or 1,500
  });
  it("en range", () => {
    expect(priceSentence("en", "Tune up", 150000, 450000, "visit", null)).toBe("For Tune up, it's 1500 to 4500 dollars a visit.");
  });
  it("19999 cents is 199 dollars and 99 cents, not 200", () => {
    expect(priceSentence("en", "Tune up", 19999, 19999, "job", null)).toBe("For Tune up, it's 199 dollars and 99 cents per job.");
    expect(priceSentence("es", "Ajuste", 19999, 19999, "job", null)).toBe("Para Ajuste, cuesta 199 dólares con 99 centavos por trabajo.");
  });
  it("min equal to max says one figure", () => {
    expect(priceSentence("en", "Tune up", 25000, 25000, "hour", null)).toBe("For Tune up, it's 250 dollars an hour.");
  });
  it("a range with cents keeps both amounts complete", () => {
    expect(priceSentence("en", "Tune up", 19999, 29999, "job", null)).toBe(
      "For Tune up, it's 199 dollars and 99 cents to 299 dollars and 99 cents per job.",
    );
    expect(priceSentence("en", "Tune up", 10000, 29999, "job", null)).toBe("For Tune up, it's 100 to 299 dollars and 99 cents per job.");
  });
  it("adds the assumptions sentence", () => {
    expect(priceSentence("en", "Tune up", 400, 600, "sq_ft", "a standard slab.")).toBe(
      "For Tune up, it's 4 to 6 dollars a square foot. A standard slab.",
    );
    expect(priceSentence("es", "Ajuste", 400, 600, "sq_ft", "una losa estándar")).toBe(
      "Para Ajuste, cuesta de 4 a 6 dólares por pie cuadrado. Una losa estándar.",
    );
  });
  it("Q147h: an owner's whole sentences read as sentences", () => {
    expect(priceSentence("en", "Tune up", 10000, 20000, "job", "Depends on the cause and roof pitch. Final price after the visit.")).toBe(
      "For Tune up, it's 100 to 200 dollars per job. Depends on the cause and roof pitch. Final price after the visit.",
    );
  });
  it("blank assumptions add nothing", () => {
    expect(priceSentence("en", "Tune up", 400, 600, "job", "  ")).toBe("For Tune up, it's 4 to 6 dollars per job.");
  });
  it("Q175: braces or a dollar sign in an owner's label are spoken as typed, never filled again", () => {
    expect(priceSentence("en", "A {min} $& {unit} job", 100, 200, "job", null)).toBe("For A {min} $& {unit} job, it's 1 to 2 dollars per job.");
  });
});

describe("hours wording", () => {
  it("times", () => {
    expect(timeText("09:30:00", "en")).toBe("9:30 am");
    expect(timeText("14:00", "en")).toBe("2 pm");
    expect(timeText("00:15", "en")).toBe("12:15 am");
    expect(timeText("12:00", "en")).toBe("noon");
    expect(timeText("12:30", "en")).toBe("12:30 pm");
    expect(timeText("12:00", "es")).toBe("12 del mediodía");
    expect(timeText("09:30:00", "es")).toBe("9:30 de la mañana");
    expect(timeText("14:00", "es")).toBe("2 de la tarde");
    expect(timeText("20:00", "es")).toBe("8 de la noche");
    expect(timeText("18:59", "es")).toBe("6:59 de la tarde");
  });
  it("open and closed days in both languages", () => {
    expect(hoursSentence("en", 1, { opens: "08:00:00", closes: "17:30:00" })).toBe("We're open Monday from 8 am to 5:30 pm.");
    expect(hoursSentence("es", 1, { opens: "08:00:00", closes: "17:30:00" })).toBe("Abrimos el lunes de 8 de la mañana a 5:30 de la tarde.");
    expect(hoursSentence("en", 0, null)).toBe("We're closed Sunday.");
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
      expect(priceSentence(l, "Tune up", 150000, 450000, "linear_ft", "x")).not.toMatch(/[\u2013\u2014]/);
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
    expect(() => priceSentence("en", "Tune up", 100, 150.5, "job", null)).toThrow(RangeError);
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

describe("slotSay (Q45)", () => {
  it("speaks the visit in the business's own time", () => {
    expect(slotSay("2026-12-16T14:00:00Z", "America/New_York", "en")).toBe("Wednesday, December 16 at 9 am");
    expect(slotSay("2026-12-16T21:30:00Z", "America/Los_Angeles", "en")).toBe("Wednesday, December 16 at 1:30 pm");
  });
  it("a day boundary follows the zone, not UTC", () => {
    expect(slotSay("2026-12-17T03:00:00Z", "America/New_York", "en")).toBe("Wednesday, December 16 at 10 pm");
  });
  it("the hour after the clocks go back is spoken as the local time (2026-11-01, 1:30 local)", () => {
    // 05:30Z is 1:30 EDT and 06:30Z is 1:30 EST: both read 1:30 am, on the same local day.
    expect(slotSay("2026-11-01T05:30:00Z", "America/New_York", "en")).toBe("Sunday, November 1 at 1:30 am");
    expect(slotSay("2026-11-01T06:30:00Z", "America/New_York", "en")).toBe("Sunday, November 1 at 1:30 am");
  });
  it("Spanish names only after the review; before it the English line is spoken", () => {
    expect(slotSay("2026-12-16T14:00:00Z", "America/New_York", "es")).toBe("Wednesday, December 16 at 9 am");
  });
});

describe("listText and fillLine (Q45)", () => {
  it("joins one, two and three items", () => {
    expect(listText(["a"], "en")).toBe("a");
    expect(listText(["a", "b"], "en")).toBe("a or b");
    expect(listText(["a", "b", "c"], "en")).toBe("a, b or c");
    expect(listText([], "en")).toBe("");
  });
  it("fills a line's holes", () => {
    expect(fillLine("booked", "en", { slot: "Wednesday, December 16 at 9 am" })).toBe("You're booked for Wednesday, December 16 at 9 am.");
    expect(fillLine("slots_offer", "en", { list: listText(["a", "b"], "en") })).toBe("I have a or b. Which works best for you?");
  });
});

describe("offerText: the offered times (Q154)", () => {
  const tz = "America/Chicago";
  const today = "2026-12-22, Tuesday"; // the shape offerSlots returns
  const at = (local: string) => new Date(`${local}:00-06:00`).toISOString();
  it.each([
    ["one day", ["2026-12-26T14:00", "2026-12-26T14:30", "2026-12-26T15:00"], "Saturday the 26th at 2, 2:30 or 3 pm"],
    ["two days", ["2026-12-26T14:00", "2026-12-26T14:30", "2026-12-28T09:00"], "Saturday the 26th at 2 or 2:30 pm, or Monday the 28th at 9 am"],
    ["three days", ["2026-12-26T15:00", "2026-12-28T15:00", "2026-12-29T15:00"], "Saturday the 26th at 3 pm, Monday the 28th at 3 pm, or Tuesday the 29th at 3 pm"],
    ["next month and year", ["2026-12-31T15:00", "2027-01-02T09:00"], "Thursday the 31st at 3 pm, or Saturday, January 2 at 9 am"],
    ["same month, next year", ["2027-12-01T08:00"], "Wednesday, December 1 at 8 am"],
    ["over noon", ["2026-12-23T11:30", "2026-12-23T12:00", "2026-12-23T12:30"], "Wednesday the 23rd at 11:30 am, noon or 12:30 pm"],
    ["am to pm", ["2026-12-22T11:30", "2026-12-22T13:00"], "Tuesday the 22nd at 11:30 am or 1 pm"],
    ["late evening stays on its own local day", ["2026-12-26T19:00"], "Saturday the 26th at 7 pm"],
    // 7 pm on 31 December here is already January in UTC.
    ["7 pm on the last day of a month is the local day, not the UTC one", ["2026-12-31T19:00"], "Thursday the 31st at 7 pm"],
  ])("%s", (_name, starts, text) => expect(offerText(starts.map(at), tz, today, "en")).toBe(text));

  it("Spanish only after the review, with the day said once; before it the English phrase", () => {
    const starts = ["2026-12-26T14:00", "2026-12-26T14:30", "2026-12-28T09:00"].map(at);
    const saved = { ...SPANISH_REVIEW };
    try {
      expect(offerText(starts, tz, today, "es")).toBe("Saturday the 26th at 2 or 2:30 pm, or Monday the 28th at 9 am");
      Object.assign(SPANISH_REVIEW, { reviewedBy: "Test Person", reviewedAt: "2026-12-12T00:00:00Z", sha256: sha256Hex(spanishCanonical()) });
      expect(offerText(starts, tz, today, "es")).toBe("el sábado 26 a las 2 o bien 2:30 de la tarde, o bien el lunes 28 a las 9 de la mañana");
    } finally {
      Object.assign(SPANISH_REVIEW, saved);
    }
  });
});
