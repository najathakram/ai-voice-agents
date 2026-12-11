import { createHash } from "node:crypto";
import type { Lang, TranslationRow } from "./types";

/** sha256 of the UTF-8 bytes, lowercase hex. The same value the database computes for a translation review. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export type LangChoice =
  | { ok: true; lang: Lang; reason: "lang_missing" | null }
  | { ok: false; lang: "en"; reason: "bad_lang" };

/**
 * The language a tool call asked for. Missing means English and is recorded as `lang_missing`;
 * anything other than en or es is refused (`bad_lang`). Sticky Spanish is applied by the tool handler.
 */
export function resolveLang(raw: unknown): LangChoice {
  if (raw === undefined || raw === null) return { ok: true, lang: "en", reason: "lang_missing" };
  if (typeof raw !== "string") return { ok: false, lang: "en", reason: "bad_lang" };
  const v = raw.trim().toLowerCase();
  if (v === "") return { ok: true, lang: "en", reason: "lang_missing" };
  if (v === "en" || v === "es") return { ok: true, lang: v, reason: null };
  return { ok: false, lang: "en", reason: "bad_lang" };
}

const STAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/**
 * Microseconds since the epoch, so a database timestamp (microsecond precision) compares exactly. A Date counts
 * in whole milliseconds. Null when the text is not a timestamp.
 */
export function toMicros(value: string | Date): bigint | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : BigInt(value.getTime()) * 1000n;
  const m = STAMP.exec(value.trim());
  if (!m) return null;
  let zone = m[4] ?? "Z";
  if (/^[+-]\d{2}$/.test(zone)) zone += ":00";
  else if (/^[+-]\d{4}$/.test(zone)) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const ms = Date.parse(`${m[1]}T${m[2]}${zone}`);
  if (Number.isNaN(ms)) return null;
  const micros = Number((m[3] ?? "").padEnd(6, "0").slice(0, 6));
  return BigInt(ms) * 1000n + BigInt(micros);
}

/**
 * The Spanish text a caller may hear for one English field: the newest row for this path whose English hash equals
 * the hash of the English that is published now and that was reviewed at or before the publish (decision.md:
 * reviewed_at <= published_at). A review after the publish is not served until the next publish. Anything else (never reviewed, English changed since)
 * is null. The English must be the exact text the database hashed (no trimming).
 */
export function pickSpanish(
  path: string,
  en: string,
  translations: readonly TranslationRow[],
  publishedAt: string | Date,
): string | null {
  const hash = sha256Hex(en);
  const cutoff = toMicros(publishedAt);
  if (cutoff === null) return null;
  let best: { at: bigint; text: string } | null = null;
  for (const t of translations) {
    if (t.path !== path || t.enSha256 !== hash) continue;
    const at = toMicros(t.reviewedAt);
    if (at === null || at > cutoff) continue;
    if (best === null || at >= best.at) best = { at, text: t.esText };
  }
  return best ? best.text : null;
}
