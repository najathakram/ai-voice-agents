import { Temporal } from "temporal-polyfill";
import { formatPhone } from "@/lib/format";
import { isCallerKind, type TextJob, type TextLanguage, type UrgentReason } from "./types";

/**
 * Fixed text bodies (decision S4, chair rulings 2 and 3). Typed variables only: business name, weekday, date, time,
 * business phone (caller texts); business name, time, a fixed reason label, callback number, app link (owner urgent
 * text); the code (our own platform text). There is no price, amount, address, customer name, transcript or free-text
 * variable, and none can be added without changing this file.
 *
 * NEEDS A PERSON'S REVIEW BEFORE RELEASE (owner decision D2): every Spanish line below is a mirror of the English
 * one written by us, not by a native speaker. The campaign filing must carry the reviewed words.
 *
 * Spanish caller texts avoid letters outside the basic GSM 7 set (a, i, o, u with an accent) on purpose: one such letter
 * turns the whole text into UCS-2 and cuts a segment from 153 to 67 characters. Words are picked to stay inside it.
 */

const BUSINESS_MAX = 40;

/** Curly quotes become straight ones; the name is otherwise sent as written (accents stay, and may cost a segment). */
function toBasicAlphabet(name: string): string {
  return name.replace(/[\u2018\u2019\u201b]/g, "'").replace(/[\u201c\u201d]/g, '"');
}

function cleanBusiness(name: string): string {
  return toBasicAlphabet(name.replace(/[\u0000-\u001f\u007f]/g, " ")).replace(/\s+/g, " ").trim().slice(0, BUSINESS_MAX).trim();
}

const EN_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const ES_DAYS = ["lun", "mar", "mie", "jue", "vie", "sab", "dom"] as const;
const ES_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const;

function zoned(iso: string, timeZone: string): Temporal.ZonedDateTime {
  return Temporal.Instant.fromEpochMilliseconds(Date.parse(iso)).toZonedDateTimeISO(timeZone);
}

/** "Thu Dec 18" (English) or "jue 18 dic" (Spanish), in the business time zone. */
export function formatTextDate(iso: string, timeZone: string, language: TextLanguage): string {
  const z = zoned(iso, timeZone);
  if (language === "es") return `${ES_DAYS[z.dayOfWeek - 1]} ${z.day} ${ES_MONTHS[z.month - 1]}`;
  return `${EN_DAYS[z.dayOfWeek - 1]} ${EN_MONTHS[z.month - 1]} ${z.day}`;
}

/** "9:30 am", built from parts so the ICU narrow no-break space never reaches a text. */
export function formatTextTime(iso: string, timeZone: string): string {
  const z = zoned(iso, timeZone);
  const hour12 = z.hour % 12 === 0 ? 12 : z.hour % 12;
  return `${hour12}:${String(z.minute).padStart(2, "0")} ${z.hour < 12 ? "am" : "pm"}`;
}

const REASONS: Record<TextLanguage, Record<UrgentReason, string>> = {
  en: {
    gas_smell: "gas smell reported",
    carbon_monoxide: "carbon monoxide alarm",
    caller_emergency: "caller says it is an emergency",
    booking_waiting: "booking not confirmed, caller is waiting",
  },
  es: {
    gas_smell: "se reporta olor a gas",
    carbon_monoxide: "alarma de monóxido de carbono",
    caller_emergency: "quien llama dice que es una emergencia",
    booking_waiting: "reserva sin confirmar, quien llama espera",
  },
};

export function reasonLabel(reason: UrgentReason, language: TextLanguage): string {
  return REASONS[language][reason];
}

/** Segments a text costs: GSM 7 is 160 (153 when joined), anything else is UCS-2 at 70 (67 when joined). */
const GSM7 =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = "^{}\\[~]|€\f";

export function segmentCount(text: string): number {
  let units = 0;
  let gsm = true;
  for (const ch of text) {
    if (GSM7.includes(ch)) units += 1;
    else if (GSM7_EXT.includes(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return units <= 160 ? 1 : Math.ceil(units / 153);
  const ucs = [...text].reduce((n, ch) => n + (ch.codePointAt(0)! > 0xffff ? 2 : 1), 0);
  return ucs <= 70 ? 1 : Math.ceil(ucs / 67);
}

function callerBody(job: TextJob): string | null {
  const iso = job.vars.startsAt;
  if (!iso) return null;
  const business = cleanBusiness(job.businessName);
  const date = formatTextDate(iso, job.tenantTimezone, job.language);
  const time = formatTextTime(iso, job.tenantTimezone);
  const phone = job.businessPhoneE164 ? formatPhone(job.businessPhoneE164) : null;
  const es = job.language === "es";
  // The first text to a number carries the rates and the STOP and HELP words; later ones keep the short STOP line.
  const fullLine = es
    ? "Pueden aplicar tarifas de mensajes y datos. Responda STOP para cancelar mensajes, HELP para ayuda."
    : "Msg and data rates may apply. Reply STOP to opt out, HELP for help.";
  const shortLine = es ? "Responda STOP para cancelar mensajes." : "Reply STOP to opt out.";
  const closing = job.firstText ? fullLine : shortLine;
  switch (job.kind) {
    case "caller_confirmation":
      return es
        ? `${business}: su visita queda reservada para el ${date} a las ${time}. ${phone ? `Para cambiarla, llame al ${phone}. ` : ""}${fullLine}`
        : `${business}: your visit is booked for ${date} at ${time}. ${phone ? `To change it, call ${phone}. ` : ""}${fullLine}`;
    case "caller_moved":
      return es
        ? `${business}: su visita ahora es el ${date} a las ${time}. ${closing}`
        : `${business}: your visit is now ${date} at ${time}. ${closing}`;
    case "caller_cancelled":
      return es
        ? `${business}: su visita del ${date} a las ${time} queda cancelada. ${phone ? `Para reservar de nuevo, llame al ${phone}. ` : ""}${closing}`
        : `${business}: your visit on ${date} at ${time} is cancelled. ${phone ? `To book again, call ${phone}. ` : ""}${closing}`;
    default:
      return null;
  }
}

function ownerBody(job: TextJob): string | null {
  const es = job.language === "es";
  if (job.kind === "verify_code") {
    if (!job.vars.code) return null;
    return es
      ? `oiee: su código es ${job.vars.code}. Vence en 10 minutos. Responda STOP para dejar de recibir alertas.`
      : `oiee: your code is ${job.vars.code}. It expires in 10 minutes. Reply STOP to stop text alerts.`;
  }
  if (job.kind === "urgent_call") {
    const { eventAt, reason, callbackE164, link } = job.vars;
    if (!eventAt || !reason) return null;
    const business = cleanBusiness(job.businessName);
    const time = formatTextTime(eventAt, job.tenantTimezone);
    const label = reasonLabel(reason, job.language);
    const callback = callbackE164
      ? es
        ? `Devuelva la llamada al ${formatPhone(callbackE164)}.`
        : `Call back ${formatPhone(callbackE164)}.`
      : es
        ? "No dejó número."
        : "No number left.";
    const details = link ? (es ? ` Detalles: ${link}.` : ` Details: ${link}.`) : "";
    return es
      ? `${business} llamada urgente a las ${time}: ${label}. ${callback}${details} Responda STOP para dejar de recibir alertas.`
      : `${business} urgent call at ${time}: ${label}. ${callback}${details} Reply STOP to stop text alerts.`;
  }
  return null;
}

/** The text for a claimed job, or null when a variable it needs is missing (the gate never lets that go out). */
export function renderText(job: TextJob): string | null {
  return isCallerKind(job.kind) ? callerBody(job) : ownerBody(job);
}
