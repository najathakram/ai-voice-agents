import { parsePhoneNumberFromString } from "libphonenumber-js/min";

/** Display formatting. Storage is UTC; display uses the tenant's IANA time zone (docs/03). */

export function formatDateTime(iso: string | null, timeZone: string): string {
  if (!iso) return "Time not recorded";
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function formatTime(iso: string | null, timeZone: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", second: "2-digit" }).format(
    new Date(iso),
  );
}

/** "11:02 AM" in the business time zone (the "Updated" line on screens that refresh themselves). */
export function formatClock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

export function formatDuration(seconds: number | null): string {
  if (seconds == null) return "-";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s.toString().padStart(2, "0")}s` : `${s}s`;
}

/** "Dec 9, 8:18 PM · 1m 15s", or just the time when the call has no length (never a stray dash). */
export function timeAndDuration(when: string, seconds: number | null): string {
  return seconds == null ? when : `${when} · ${formatDuration(seconds)}`;
}

/** North American numbers as (555) 010-0001; others stay E.164. */
export function formatPhone(e164: string | null, withheld = false): string {
  if (withheld) return "Caller ID withheld";
  if (!e164) return "Unknown number";
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/**
 * Fictional numbers that real people never have but our seeds, docs and tests use: NXX-555-0100 to 0199 (any area code)
 * and the all-synthetic block +1 555 01xx xxxx. libphonenumber calls the second kind invalid (555 is no area code),
 * so they are accepted here on purpose and tested in tests/unit/format.test.ts.
 */
const FICTIONAL_E164 = /^\+1(?:[2-9]\d{2}55501\d{2}|55501\d{5})$/;

/**
 * Turns what a person types ("(512) 555-0142", "512 555 0142", "+1 512 555 0142") into E.164, using libphonenumber-js
 * (min metadata, default country US). Extensions and letters are refused. Returns null when it cannot be a phone number.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  const compact = raw.replace(/[\s().-]/g, "");
  if (!/^\+?\d+$/.test(compact)) return null;
  const parsed = parsePhoneNumberFromString(raw, "US");
  if (!parsed || parsed.ext) return null;
  if (parsed.isValid() || FICTIONAL_E164.test(parsed.number)) return parsed.number;
  return null;
}

/** Offset (mm:ss) of a turn from the call start, for transcript timestamps. */
export function offsetLabel(turnIso: string | null, callStartIso: string | null): string | null {
  if (!turnIso || !callStartIso) return null;
  const diff = Math.max(0, Math.round((Date.parse(turnIso) - Date.parse(callStartIso)) / 1000));
  return `${Math.floor(diff / 60)}:${(diff % 60).toString().padStart(2, "0")}`;
}

/** Readable zone name for the header ("Eastern Time"); falls back to the IANA id. */
export function timeZoneLabel(timeZone: string): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" })
      .formatToParts(new Date())
      .find((p) => p.type === "timeZoneName");
    return part?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}
