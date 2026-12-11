import {
  DAY_NAMES,
  FIXED_LINES,
  MONEY,
  TIME_SUFFIX,
  UNIT_PHRASE,
  spanishLinesReviewed,
  type FixedLineKey,
} from "./fixed-lines";
import type { Lang, PriceUnit } from "./types";

/** Every sentence is a fixed template filled with values. Nothing here is generated or rounded. */

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}

/** True only when a named person has reviewed the current Spanish fixed text. Until then no tool speaks it. */
export function spanishAllowed(): boolean {
  return spanishLinesReviewed();
}

/** A fixed line. Spanish is spoken only once reviewed; until then the English line is given. */
export function line(key: FixedLineKey, lang: Lang): string {
  return FIXED_LINES[key][lang === "es" && spanishAllowed() ? "es" : "en"];
}

/** Whole dollars and cents of an integer cent amount. Anything else is refused: money is never rounded. */
function split(cents: number): { d: number; c: number } {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError("cents must be a non-negative integer");
  return { d: Math.floor(cents / 100), c: cents % 100 };
}

/** "1500 dollars", "199 dollars and 99 cents". No group separator, no rounding. */
export function moneyText(cents: number, lang: Lang): string {
  const { d, c } = split(cents);
  const text =
    c === 0
      ? fill(MONEY.whole[lang], { d: String(d) })
      : fill(MONEY.withCents[lang], { d: String(d), c: String(c) });
  // One dollar, one cent: singular.
  return lang === "en"
    ? text.replace(/^1 dollars/, "1 dollar").replace(/ 1 cents$/, " 1 cent")
    : text.replace(/^1 dólares/, "1 dólar").replace(/ 1 centavos$/, " 1 centavo");
}

/** The low end of a range: just the number when it is whole dollars ("1500"), the full phrase otherwise. */
function rangeLow(cents: number, lang: Lang): string {
  const { d, c } = split(cents);
  return c === 0 ? String(d) : moneyText(cents, lang);
}

export function unitPhrase(unit: PriceUnit, lang: Lang): string {
  return UNIT_PHRASE[unit][lang];
}

/** The approved price as one sentence, plus the assumptions sentence when there are any. */
export function priceSentence(
  lang: Lang,
  minCents: number,
  maxCents: number,
  unit: PriceUnit,
  assumptions: string | null,
): string {
  const u = unitPhrase(unit, lang);
  const main =
    minCents === maxCents
      ? fill(FIXED_LINES.price_single[lang], { amount: moneyText(minCents, lang), unit: u })
      : fill(FIXED_LINES.price_range[lang], { min: rangeLow(minCents, lang), max: moneyText(maxCents, lang), unit: u });
  if (!assumptions || assumptions.trim() === "") return main;
  const text = assumptions.trim().replace(/[.]+$/, "");
  return `${main} ${fill(FIXED_LINES.price_assumes[lang], { text })}`;
}

/** "9:30 am", "2 pm", "9:30 de la mañana", "2 de la tarde", "8 de la noche". Input "HH:MM" or "HH:MM:SS". */
export function timeText(clock: string, lang: Lang): string {
  const [hh = "0", mm = "0"] = clock.split(":");
  const h = Number(hh);
  const m = Number(mm);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const body = m === 0 ? String(h12) : `${h12}:${String(m).padStart(2, "0")}`;
  if (lang === "en") return `${body} ${h < 12 ? TIME_SUFFIX.en.am : TIME_SUFFIX.en.pm}`;
  const suffix = h < 12 ? TIME_SUFFIX.es.morning : h < 19 ? TIME_SUFFIX.es.afternoon : TIME_SUFFIX.es.evening;
  return `${body} ${suffix}`;
}

export function dayName(weekday: number, lang: Lang): string {
  return DAY_NAMES[lang][weekday] ?? "";
}

/** One day's hours: open from/to, or closed (no hours row or a closed date). */
export function hoursSentence(lang: Lang, weekday: number, hours: { opens: string; closes: string } | null): string {
  const day = dayName(weekday, lang);
  if (!hours) return fill(FIXED_LINES.hours_closed[lang], { day });
  return fill(FIXED_LINES.hours_open[lang], {
    day,
    open: timeText(hours.opens, lang),
    close: timeText(hours.closes, lang),
  });
}
