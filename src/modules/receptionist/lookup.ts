import { localDate } from "@/modules/pricing/evaluate";
import { DAY_NAMES } from "./fixed-lines";
import { pickSpanish } from "./i18n";
import type { KnowledgeContent, KnowledgeTopic, Lang, TranslationRow } from "./types";

/** Pure fact lookup over the PUBLISHED English knowledge. Spanish is served only from reviewed, current translations. */

export interface Fact {
  /** Item id, or the topic name for about and area. */
  id: string;
  /** The text to speak, already in the served language. */
  text: string;
}

export type LookupResult =
  | { kind: "ok"; facts: Fact[] }
  | { kind: "no_match" }
  /** Something matched in English but nothing of it has current reviewed Spanish. Never English text. */
  | { kind: "no_translation" };

export const MAX_FACTS = 3;

const STOPWORDS = new Set(
  (
    "a an and are as at be by can could do does for from have how i if in is it its me my of on or our so that the " +
    "their there they this to us we what when where which who will with you your about any get need want would please"
  ).split(" "),
);

function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("es")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s")) return w.slice(0, -1);
  return w;
}

export function tokens(text: string): string[] {
  const out = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w))
    .map(stem);
  return [...new Set(out)];
}

/** Number of distinct question words that appear in the English text. */
export function overlap(question: string, english: string): number {
  const q = tokens(question);
  if (q.length === 0) return 0;
  const hay = new Set(tokens(english));
  let n = 0;
  for (const w of q) if (hay.has(w)) n += 1;
  return n;
}

interface Candidate {
  id: string;
  /** English text that is matched against the question. */
  matchOn: string;
  /** Every field spoken for this fact: path and English. All must have Spanish for an es answer. */
  spoken: { path: string; en: string }[];
}

function candidates(content: KnowledgeContent, topic: Exclude<KnowledgeTopic, "hours">): Candidate[] {
  switch (topic) {
    case "about":
      return content.about.trim() ? [{ id: "about", matchOn: content.about, spoken: [{ path: "about", en: content.about }] }] : [];
    case "area":
      return content.serviceArea.summary.trim()
        ? [
            {
              id: "area",
              matchOn: content.serviceArea.summary,
              spoken: [{ path: "serviceArea.summary", en: content.serviceArea.summary }],
            },
          ]
        : [];
    case "services":
      return content.services
        .filter((s) => s.offered)
        .map((s) => ({
          id: s.id,
          matchOn: `${s.name} ${s.description}`,
          spoken: [
            { path: `services[${s.id}].name`, en: s.name },
            ...(s.description.trim() ? [{ path: `services[${s.id}].description`, en: s.description }] : []),
          ],
        }));
    case "faq":
      return content.faqs.map((f) => ({
        id: f.id,
        matchOn: `${f.question} ${f.answer}`,
        spoken: [{ path: `faqs[${f.id}].answer`, en: f.answer }],
      }));
    case "policies":
      return content.policies.map((p) => ({
        id: p.id,
        matchOn: `${p.topic} ${p.text}`,
        spoken: [{ path: `policies[${p.id}].text`, en: p.text }],
      }));
  }
}

/**
 * At most three facts for a topic. The question is scored by word overlap on the English text. About and
 * area answer with their one field. Hours are not here (they come from the schedule tables).
 *
 * es: the top match must have current reviewed Spanish for every spoken field, else `no_translation`
 * (never the English text). Lower matches without Spanish are dropped.
 */
export function findFacts(
  content: KnowledgeContent,
  topic: Exclude<KnowledgeTopic, "hours">,
  question: string,
  lang: Lang,
  translations: readonly TranslationRow[],
  publishedAt: string | Date,
): LookupResult {
  const all = candidates(content, topic);
  let ranked: Candidate[];
  if (topic === "about" || topic === "area") {
    ranked = all;
  } else if (tokens(question).length === 0) {
    ranked = all.slice(0, MAX_FACTS);
  } else {
    ranked = all
      .map((c, i) => ({ c, i, score: overlap(question, c.matchOn) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, MAX_FACTS)
      .map((x) => x.c);
  }
  if (ranked.length === 0) return { kind: "no_match" };

  const speak = (c: Candidate): string | null => {
    const parts: string[] = [];
    for (const f of c.spoken) {
      if (lang === "en") {
        parts.push(f.en);
        continue;
      }
      const es = pickSpanish(f.path, f.en, translations, publishedAt);
      if (es === null) return null;
      parts.push(es);
    }
    return parts.join(". ").replace(/\.\./g, ".");
  };

  const facts: Fact[] = [];
  for (const [i, c] of ranked.entries()) {
    const text = speak(c);
    if (text === null) {
      if (i === 0) return { kind: "no_translation" };
      continue;
    }
    facts.push({ id: c.id, text });
  }
  return { kind: "ok", facts };
}

// ---------- Hours ----------

export interface HoursTarget {
  date: string; // YYYY-MM-DD, tenant local
  weekday: number; // 0 = Sunday
}

function plainName(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function addDays(date: string, days: number): HoursTarget {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return { date: dt.toISOString().slice(0, 10), weekday: dt.getUTCDay() };
}

/**
 * Which days a hours question is about: days named in the question (the next one, today included),
 * "today" and "tomorrow", "weekend" (Saturday and Sunday), else today and tomorrow. At most three, in the order asked.
 */
export function hoursTargets(question: string, nowUtc: Date, timeZone: string): HoursTarget[] {
  const today = addDays(localDate(nowUtc, timeZone), 0);
  const q = ` ${plainName(question)} `;
  const found: { at: number; t: HoursTarget }[] = [];
  const find = (word: string): number => q.indexOf(` ${word}`);
  for (const lang of ["en", "es"] as const) {
    DAY_NAMES[lang].forEach((name, weekday) => {
      const at = find(plainName(name));
      if (at >= 0) found.push({ at, t: addDays(today.date, (weekday - today.weekday + 7) % 7) });
    });
  }
  for (const [word, offset] of [["today", 0], ["hoy", 0], ["tomorrow", 1]] as const) {
    const at = find(word);
    if (at >= 0) found.push({ at, t: addDays(today.date, offset) });
  }
  for (const word of ["weekend", "fin de semana"]) {
    const at = find(word);
    if (at >= 0) for (const day of [6, 0]) found.push({ at, t: addDays(today.date, (day - today.weekday + 7) % 7) });
  }
  const seen = new Set<string>();
  const targets = found
    .sort((a, b) => a.at - b.at)
    .map((f) => f.t)
    .filter((t) => (seen.has(t.date) ? false : (seen.add(t.date), true)))
    .slice(0, MAX_FACTS);
  return targets.length > 0 ? targets : [today, addDays(today.date, 1)];
}
