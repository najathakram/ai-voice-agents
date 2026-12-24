import type { TextLanguage } from "./types";

/**
 * The spoken consent question, version `consent-v1` (decision S4, chair ruling 1). Twilio error 30979 requires the exact
 * words used to ask for consent to be filed with each campaign, so the words are fixed, versioned and never rewritten by
 * the model. Read after the booking is set, and only when `caller_text_promise_allowed` is true. Only a clear yes is
 * `granted`; silence, an unclear answer or no is `refused`.
 *
 * NEEDS A PERSON'S REVIEW BEFORE RELEASE (owner decision D2): the Spanish wording is a mirror of the English one and has
 * not been read by a native speaker. Changing either language means a new version string and a new campaign filing.
 */
export const CONSENT_SCRIPT_VERSION = "consent-v1";

/** Q54: said after the answer is saved. Kept out of FIXED_LINES, whose hash guards stored releases. */
export const CONSENT_REPLIES = { granted: "Great, thanks.", refused: "No problem, we won't text you." } as const;

export function consentQuestion(language: TextLanguage, business: string, last4: string): string {
  if (language === "es") {
    return `¿Puede ${business} enviarle mensajes de texto sobre esta visita al número que termina en ${last4}? Son de 1 a 3 mensajes. Pueden aplicar tarifas de mensajes y datos, y puede responder STOP en cualquier momento. ¿Está bien?`;
  }
  return `Can ${business} text you about this visit at the number ending in ${last4}? It's about 1 to 3 texts. Message and data rates may apply, and you can reply STOP at any time. Is that OK?`;
}
