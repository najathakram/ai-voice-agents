/**
 * Stop words the app honours on its own, whatever Twilio's Advanced Opt-Out did with the message (red team F1).
 * The first six are Twilio's English defaults (twilio-docs.md s3); the rest are the Spanish set the Messaging Service
 * must also carry (`spanish_keywords_set`). The app never replies to STOP, START or HELP: Twilio does.
 * Matching is on the whole message only, as Twilio does, after trim, lower-casing, accent folding and edge punctuation:
 * "Cancel my appointment Tuesday" is a normal reply the owner must see, not a stop.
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

/** "keyword_app" when the whole body is one of the stop words, else null. Body is never kept. */
export function matchOptOut(body: string | null | undefined): "keyword_app" | null {
  const text = fold(body ?? "");
  if (!text) return null;
  const strip = (w: string) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
  return WORDS.has(strip(text)) ? "keyword_app" : null;
}
