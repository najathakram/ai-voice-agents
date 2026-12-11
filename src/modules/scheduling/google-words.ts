/**
 * What the Google connect flow says, and the codes it says it with (S6 B8). No server-only import: the screen reads the
 * `?google=<code>` result address with these. Plain words, sentence case, no dashes. A code is the only thing that ever
 * travels in an address: no token, no code from Google, no nonce, no error text.
 */

export const SCHEDULING_PATH = "/settings/scheduling";

export const GOOGLE_OUTCOMES = [
  "connected",
  "consent_refused",
  "state_mismatch",
  "state_used",
  "state_expired",
  "state_unknown",
  "refused",
  "google_failed",
  "missing_scope",
  "no_refresh_token",
  "not_set_up",
  "save_failed",
] as const;
export type GoogleOutcome = (typeof GOOGLE_OUTCOMES)[number];

export function isGoogleOutcome(v: unknown): v is GoogleOutcome {
  return typeof v === "string" && (GOOGLE_OUTCOMES as readonly string[]).includes(v);
}

const SENTENCES: Record<GoogleOutcome, string> = {
  connected: "Google Calendar is connected.",
  consent_refused: "You did not allow access, so nothing was connected.",
  state_mismatch: "That connection could not be checked. Press Connect to start again.",
  state_used: "That connection link was already used. Press Connect to start again.",
  state_expired: "That connection link ran out. Press Connect to start again.",
  state_unknown: "That connection link is not valid. Press Connect to start again.",
  refused: "This account cannot finish that connection. Only an owner can connect a calendar.",
  google_failed: "Google did not finish the connection. Nothing was changed. Try again in a minute.",
  missing_scope: "Google did not give access to your calendar. Connect again and allow all options.",
  no_refresh_token: "Google did not allow oiee to stay connected. Nothing was changed. Connect again.",
  not_set_up: "Google sign-in is not set up for this workspace.",
  save_failed: "The connection could not be saved. Nothing was changed. Try again.",
};

export function googleOutcomeSentence(code: GoogleOutcome): string {
  return SENTENCES[code];
}

/** Whether the result is good news (the screen styles a refusal differently). */
export function isGoogleSuccess(code: GoogleOutcome): boolean {
  return code === "connected";
}

export function googleResultHref(code: GoogleOutcome): string {
  return `${SCHEDULING_PATH}?google=${code}`;
}
