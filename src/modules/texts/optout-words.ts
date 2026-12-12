/**
 * Stop words the app honours on its own, whatever Twilio's Advanced Opt-Out did with the message (red team F1).
 * The first six are Twilio's English defaults (twilio-docs.md s3); the rest are the Spanish set the Messaging Service
 * must also carry (`spanish_keywords_set`). The app never replies to STOP, START or HELP: Twilio does.
 * A message opts out when, after trim, lower-casing and accent folding, it is a stop word alone (also with spaces and
 * hyphens removed: "opt out", "opt-out"), or it starts with a stop word and every other word is a stop word or a filler
 * ("STOP please", "stop texting me", "alto ya"). Anything else that merely starts with one ("Cancel my appointment
 * Tuesday", "Stop by tomorrow") is a normal reply the owner must see. "End now" and "Cancel all" do opt out: when
 * nothing else is said, erring toward stopping is right.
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
const FILLER: ReadonlySet<string> = new Set(["please", "all", "now", "me", "text", "texts", "texting", "message", "messages", "por", "favor", "ya", "mensajes"]);

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/** "keyword_app" when the body is a clear stop request (see the file comment), else null. Body is never kept. */
export function matchOptOut(body: string | null | undefined): "keyword_app" | null {
  const text = fold(body ?? "");
  if (!text) return null;
  const strip = (w: string) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
  if (WORDS.has(strip(text)) || WORDS.has(text.replace(/[\s-]+/g, "").replace(/[^a-z0-9]+$/, ""))) return "keyword_app";
  const [first = "", ...rest] = text.split(/[^a-z0-9]+/).filter(Boolean);
  return WORDS.has(first) && rest.every((w) => WORDS.has(w) || FILLER.has(w)) ? "keyword_app" : null;
}
