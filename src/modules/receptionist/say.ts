import { Temporal } from "temporal-polyfill";
import {
  DAY_NAMES,
  FIXED_LINES,
  MONEY,
  MONTH_NAMES,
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

/** The approved price as one sentence naming the service, plus the assumptions sentence when there are any. */
export function priceSentence(
  lang: Lang,
  service: string,
  minCents: number,
  maxCents: number,
  unit: PriceUnit,
  assumptions: string | null,
): string {
  const u = unitPhrase(unit, lang);
  const main =
    minCents === maxCents
      ? fill(FIXED_LINES.price_single[lang], { service, amount: moneyText(minCents, lang), unit: u })
      : fill(FIXED_LINES.price_range[lang], { service, min: rangeLow(minCents, lang), max: moneyText(maxCents, lang), unit: u });
  if (!assumptions || assumptions.trim() === "") return main;
  const text = assumptions.trim().replace(/[.]+$/, "");
  return `${main} ${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** "9:30 am", "2 pm", "9:30 de la mañana", "2 de la tarde", "8 de la noche". Input "HH:MM" or "HH:MM:SS". */
export function timeText(clock: string, lang: Lang): string {
  const [hh = "0", mm = "0"] = clock.split(":");
  const h = Number(hh);
  const m = Number(mm);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const body = m === 0 ? String(h12) : `${h12}:${String(m).padStart(2, "0")}`;
  if (lang === "en" && h === 12 && m === 0) return "noon";
  if (lang === "en") return `${body} ${h < 12 ? TIME_SUFFIX.en.am : TIME_SUFFIX.en.pm}`;
  const suffix = h === 12 && m === 0 ? TIME_SUFFIX.es.noon : h < 12 ? TIME_SUFFIX.es.morning : h < 19 ? TIME_SUFFIX.es.afternoon : TIME_SUFFIX.es.evening;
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

/** "Wednesday, December 16 at 9 am": a visit's start in the business's own time. Names follow the same Spanish gate as `line`. */
export function slotSay(startIso: string, timeZone: string, lang: Lang): string {
  const use: Lang = lang === "es" && spanishAllowed() ? "es" : "en";
  const z = Temporal.Instant.from(startIso).toZonedDateTimeISO(timeZone);
  return fill(FIXED_LINES.slot_time[use], { ...dayParts(z, use), date: String(z.day), time: clockOf(z, use) });
}

const clockOf = (z: Temporal.ZonedDateTime, use: Lang) => timeText(`${z.hour}:${z.minute}`, use);
// Temporal: Monday 1 .. Sunday 7; ours: Sunday 0
const dayParts = (z: Temporal.ZonedDateTime, use: Lang) => ({ day: dayName(z.dayOfWeek % 7, use), month: MONTH_NAMES[use][z.month - 1] ?? "" });
const nth = (d: number) => `${d}${d > 10 && d < 14 ? "th" : (["th", "st", "nd", "rd"][d % 10] ?? "th")}`;

/**
 * The offered starts as one phrase: "Saturday the 26th at 2 or 2:30 pm, or Monday the 28th at 9 am". Each day is said once, the
 * month only when it is not the month of `today` (starts YYYY-MM-DD, business time), am or pm once when it does not change.
 */
export function offerText(starts: readonly string[], timeZone: string, today: string, lang: Lang): string {
  const use: Lang = lang === "es" && spanishAllowed() ? "es" : "en";
  const days = new Map<string, Temporal.ZonedDateTime[]>();
  for (const s of starts) {
    const z = Temporal.Instant.from(s).toZonedDateTimeISO(timeZone);
    const key = z.toPlainDate().toString();
    days.set(key, [...(days.get(key) ?? []), z]);
  }
  const parts = [...days].map(([key, zs]) => {
    const z = zs[0]!;
    const near = key.slice(0, 7) === today.slice(0, 7);
    const clocks = zs.map((x) => clockOf(x, use));
    const suffix = (t: string | undefined) => t?.split(" ").slice(1).join(" ");
    const times = clocks.map((t, i) => (suffix(t) && suffix(t) === suffix(clocks[i + 1]) ? t.split(" ")[0]! : t));
    return fill(FIXED_LINES[near ? "slot_near" : "slot_time"][use], { ...dayParts(z, use), date: near && use === "en" ? nth(z.day) : String(z.day), time: listText(times, use) });
  });
  return parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")}, ${line("or", use)} ${parts[parts.length - 1]}`;
}

/** A fixed line with its values filled in ("You're booked for {slot}."). Spanish follows the same gate as `line`. */
export function fillLine(key: FixedLineKey, lang: Lang, values: Record<string, string>): string {
  return fill(line(key, lang), values);
}

/** "A", "A or B", "A, B or C". */
export function listText(items: readonly string[], lang: Lang): string {
  const last = items[items.length - 1] ?? "";
  if (items.length < 2) return last;
  return `${items.slice(0, -1).join(", ")} ${line("or", lang)} ${last}`;
}

