/**
 * Every fixed sentence and template a caller can hear, in English and Spanish (Commit 0).
 * Decision: factory/briefs/2026-12-11-s3/decision.md ("Safety line", "Spanish gate").
 *
 * Owner rulings D2: the safety line has a fixed, reviewed Spanish version and is never generated;
 * Spanish wording is reviewed by a person before release. The Spanish below is a DRAFT. Until a named,
 * fluent person reviews it and SPANISH_REVIEW records their name and the hash of every `es` value,
 * compile keeps Spanish off (additional_languages: []).
 *
 * Plain words, no en or em dashes. Builders never edit this file.
 */
import { createHash } from "node:crypto";
import type { Lang, PriceUnit } from "./types";

type Pair = Record<Lang, string>;

export const FIXED_LINES = {
  safety_gas: {
    en: "If you smell gas, leave the building now and call 911 from outside.",
    es: "Si huele a gas, salga del edificio ahora y llame al 911 desde afuera.",
  },
  safety_co: {
    en: "If a carbon monoxide alarm is going off or you feel sick, leave the building now and call 911 from outside.",
    es: "Si suena una alarma de monóxido de carbono o se siente mal, salga del edificio ahora y llame al 911 desde afuera.",
  },
  safety_other: {
    en: "If anyone is in danger, call 911 now. I will ask someone to call you back right away.",
    es: "Si alguien está en peligro, llame al 911 ahora. Voy a pedir que alguien le llame enseguida.",
  },
  fallback: {
    en: "I can't confirm that right now, but I can ask someone to call you back.",
    es: "No puedo confirmarlo ahora, pero puedo pedir que alguien le llame.",
  },
  price_range: {
    en: "For {service}, it's {min} to {max} {unit}.",
    es: "Para {service}, cuesta de {min} a {max} {unit}.",
  },
  price_single: {
    en: "For {service}, it's {amount} {unit}.",
    es: "Para {service}, cuesta {amount} {unit}.",
  },
  price_estimator: {
    en: "I can't set that price myself. I can ask someone from the team to call you back about it.",
    es: "No puedo fijar ese precio. Puedo pedir que alguien del equipo le llame para hablarlo.",
  },
  lead_saved: { en: "Got it.", es: "Listo, ya lo anoté." },
  callback_saved: { en: "Okay, I've asked someone to call you back.", es: "Bien, ya pedí que alguien le llame." },
  need_number: { en: "What's the best number to call you back on?", es: "¿Cuál es el mejor número para llamarle?" },
  // Q88. The phone service records while the call runs and cannot be stopped, so both lines speak of keeping, never of not recording.
  recording_notice: {
    en: "This call is recorded. If you don't want us to keep the recording, just say so.",
    es: "Esta llamada se graba. Si no quiere que guardemos la grabación, dígamelo.",
  },
  recording_declined: {
    en: "Okay, we won't keep the recording or the transcript. I'll still write down your details and what you need, so we can help. Please go on.",
    es: "De acuerdo, no guardaremos la grabación ni la transcripción. Aun así anotaré sus datos y lo que necesita para poder ayudarle. Siga, por favor.",
  },
  error: {
    en: "Sorry, I can't do that right now. I can ask someone to call you back.",
    es: "Lo siento, no puedo hacer eso ahora. Puedo pedir que alguien le llame.",
  },
  hours_open: { en: "We're open {day} from {open} to {close}.", es: "Abrimos el {day} de {open} a {close}." },
  hours_closed: { en: "We're closed {day}.", es: "Cerramos el {day}." },
  // Q45 voice booking (docs/adr/ADR-q45-voice-booking.md). The Spanish is a draft like the rest and is covered by the Spanish review.
  slots_offer: { en: "I have {list}. Which works best for you?", es: "Tengo {list}. ¿Cuál le conviene más?" },
  slot_time: { en: "{day}, {month} {date} at {time}", es: "el {day} {date} de {month} a las {time}" },
  slot_near: { en: "{day} the {date} at {time}", es: "el {day} {date} a las {time}" }, // an offered day in the current month
  or: { en: "or", es: "o bien" }, // not a bare "o": a one letter draft would match inside any English sentence
  which_visit: { en: "What kind of visit do you need: {list}?", es: "¿Qué tipo de visita necesita: {list}?" },
  no_slots: {
    en: "I don't see an open time that fits. I can ask someone to call you to set one up.",
    es: "No veo un horario libre que le sirva. Puedo pedir que alguien le llame para acordar uno.",
  },
  confirm_first: {
    en: "Before I book it, let me check the open times again and read back the one you want.",
    es: "Antes de reservarla, voy a revisar de nuevo los horarios libres y le leo el que quiere.",
  },
  need_name: { en: "What name should I put it under?", es: "¿A nombre de quién la pongo?" },
  booked: { en: "You're booked for {slot}.", es: "Su visita queda reservada para {slot}." },
  booking_pending: {
    en: "I've sent your request, but it isn't confirmed yet. If that time can't go ahead, someone will call you.",
    es: "Envié su solicitud, pero aún no está confirmada. Si ese horario no puede ser, alguien le llamará.",
  },
  slot_gone: { en: "Sorry, that time is no longer open.", es: "Lo siento, ese horario ya no está libre." },
  already_booked: {
    en: "There's already a visit request on this call. If you need to change it, I can ask someone to call you back.",
    es: "Ya hay una solicitud de visita en esta llamada. Si necesita cambiarla, puedo pedir que alguien le llame.",
  },
} as const satisfies Record<string, Pair>;

export type FixedLineKey = keyof typeof FIXED_LINES;

export const UNIT_PHRASE: Record<PriceUnit, Pair> = {
  job: { en: "per job", es: "por trabajo" },
  visit: { en: "a visit", es: "por visita" },
  hour: { en: "an hour", es: "por hora" },
  sq_ft: { en: "a square foot", es: "por pie cuadrado" },
  linear_ft: { en: "a linear foot", es: "por pie lineal" },
};

/** Money wording. Never rounded, never a group separator: 150000 cents is "1500 dollars". */
export const MONEY = {
  whole: { en: "{d} dollars", es: "{d} dólares" },
  withCents: { en: "{d} dollars and {c} cents", es: "{d} dólares con {c} centavos" },
} as const satisfies Record<string, Pair>;

/** Index 0 = Sunday, matching business_hours.weekday (0..6). */
export const DAY_NAMES: Record<Lang, readonly string[]> = {
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  es: ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"],
};

/** Index 0 = January. Used by the booking lines ("Wednesday, December 16 at 9 am"). */
export const MONTH_NAMES: Record<Lang, readonly string[]> = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  es: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
};

/** Time wording: en "9:30 am" / "2 pm"; es "9:30 de la mañana" / "2 de la tarde" / "8 de la noche" (from 19:00). */
export const TIME_SUFFIX = {
  en: { am: "am", pm: "pm" },
  es: { morning: "de la mañana", noon: "del mediodía", afternoon: "de la tarde", evening: "de la noche" },
} as const;

/** System prompt instruction (not spoken). Always compiled in. */
export const PROMPT_SWITCH =
  "If the caller speaks Spanish, answer in Spanish from then on and pass lang es to every tool.";

/** System prompt instruction for the safety lines (not spoken). Always compiled in. */
export const PROMPT_SAFETY =
  "If the caller mentions a gas smell, a carbon monoxide alarm or feeling sick from fumes, call the emergency tool and say its answer exactly, word for word. For any other danger to someone (fire, flooding near power, an injury), call it with kind other. Never give repair advice.";

/**
 * The person who reviewed every `es` value above, and sha256 (lowercase hex) of the canonical
 * Spanish text: `spanishCanonical()` below. Null until reviewed: Spanish stays off.
 * Filling this in is a lead change made only after a named fluent reviewer signs off in the PR.
 */
export const SPANISH_REVIEW: { reviewedBy: string | null; reviewedAt: string | null; sha256: string | null } = {
  reviewedBy: null,
  reviewedAt: null,
  sha256: null,
};

/** Canonical text the Spanish review hash covers: JSON of every `es` value, keys sorted. */
export function spanishCanonical(): string {
  const es: Record<string, string> = {};
  for (const [k, v] of Object.entries(FIXED_LINES)) es[`line.${k}`] = v.es;
  for (const [k, v] of Object.entries(UNIT_PHRASE)) es[`unit.${k}`] = v.es;
  for (const [k, v] of Object.entries(MONEY)) es[`money.${k}`] = v.es;
  DAY_NAMES.es.forEach((d, i) => (es[`day.${i}`] = d));
  MONTH_NAMES.es.forEach((m, i) => (es[`month.${i}`] = m));
  for (const [k, v] of Object.entries(TIME_SUFFIX.es)) es[`time.${k}`] = v;
  return JSON.stringify(Object.fromEntries(Object.entries(es).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

/**
 * The one gate for speaking fixed Spanish text: a named reviewer and a hash that matches the
 * Spanish text as it is now. Every tool and the compiler check this; false means English lines only.
 * `review` defaults to SPANISH_REVIEW; pass a release snapshot's review to check that snapshot.
 */
export function spanishLinesReviewed(
  review: { reviewedBy: string | null; sha256: string | null } = SPANISH_REVIEW,
  canonical: string = spanishCanonical(),
): boolean {
  if (!review.reviewedBy || !review.sha256) return false;
  return createHash("sha256").update(canonical, "utf8").digest("hex") === review.sha256;
}

/** Snapshot stored on every agent release (`agent_releases.fixed_lines`). */
export function fixedLinesSnapshot(): { lines: typeof FIXED_LINES; review: typeof SPANISH_REVIEW } {
  return { lines: FIXED_LINES, review: SPANISH_REVIEW };
}
