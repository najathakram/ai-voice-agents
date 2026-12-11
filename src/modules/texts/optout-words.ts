/**
 * Stop words the app honours on its own, whatever Twilio's Advanced Opt-Out did with the message (red team F1).
 * The first six are Twilio's English defaults (twilio-docs.md s3); the rest are the Spanish set the Messaging Service
 * must also carry (`spanish_keywords_set`). The app never replies to STOP, START or HELP: Twilio does.
 * Matching is on the whole message or its first word, after trim, lower-casing and accent folding.
 */
export const OPT_OUT_WORDS = [
  "stop",
  "stopall",
  "unsubscribe",
  "end",
  "quit",
  "cancel",
  "revoke",
  "optout",
  "parar",
  "alto",
  "detener",
  "cancelar",
  "baja",
] as const;

const WORDS: ReadonlySet<string> = new Set(OPT_OUT_WORDS);

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/** "keyword_app" when the body is one of the stop words (alone or as the first word), else null. Body is never kept. */
export function matchOptOut(body: string | null | undefined): "keyword_app" | null {
  const text = fold(body ?? "");
  if (!text) return null;
  const strip = (w: string) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
  if (WORDS.has(strip(text))) return "keyword_app";
  const first = strip(text.split(/\s+/, 1)[0] ?? "");
  return WORDS.has(first) ? "keyword_app" : null;
}
