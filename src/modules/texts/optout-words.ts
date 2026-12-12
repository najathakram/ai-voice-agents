/**
 * Stop words the app honours on its own, whatever Twilio's Advanced Opt-Out did with the message (red team F1).
 * The first eight are Twilio's English defaults (twilio-docs.md s3); the rest are the Spanish set the Messaging Service
 * must also carry (`spanish_keywords_set`). The app never replies to STOP, START or HELP: Twilio does.
 * A message opts out when, after lower-casing and accent folding, it holds a stop word and every other word is a stop
 * word or a filler ("STOP please", "please stop texting me", "alto ya"). "opt out" and "un-subscribe" count as one word.
 * Any other word makes it a normal reply the owner must see ("Cancel my appointment Tuesday", "Stop by tomorrow").
 * "End now" and "Cancel all" do opt out: when nothing else is said, erring toward stopping is right.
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
const FILLER: ReadonlySet<string> = new Set(["please", "all", "now", "me", "text", "texts", "texting", "messaging", "message", "messages", "sending", "thanks", "thank", "you", "por", "favor", "ya", "mensajes", "gracias"]);

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/** "keyword_app" when the body is a clear stop request (see the file comment), else null. Body is never kept. */
export function matchOptOut(body: string | null | undefined): "keyword_app" | null {
  const words = fold(body ?? "").replace(/\b(opt|un)[^a-z0-9]+(out|subscribe)\b/g, "$1$2").split(/[^a-z0-9]+/).filter(Boolean);
  return words.some((w) => WORDS.has(w)) && words.every((w) => WORDS.has(w) || FILLER.has(w)) ? "keyword_app" : null;
}
