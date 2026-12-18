import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";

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
  "wrong_address",
  "save_failed",
  "stale_tenant",
] as const;
export type GoogleOutcome = (typeof GOOGLE_OUTCOMES)[number];

export function isGoogleOutcome(v: unknown): v is GoogleOutcome {
  return typeof v === "string" && (GOOGLE_OUTCOMES as readonly string[]).includes(v);
}

const SENTENCES: Record<GoogleOutcome, string> = {
  connected: "Google Calendar is connected.",
  consent_refused: "Nothing was connected. You can try again any time.",
  state_mismatch: "That connection could not be checked. Press Connect to start again.",
  state_used: "That connection link was already used. Press Connect to start again.",
  state_expired: "That connection link ran out. Press Connect to start again.",
  state_unknown: "That connection link is not valid. Press Connect to start again.",
  refused: "This account cannot finish that connection. Only an owner can connect a calendar.",
  google_failed: "Google didn't finish. Nothing was changed. Try again in a minute.",
  missing_scope: "Google needs all 3 boxes ticked. Press Connect Google Calendar and tick every box.",
  no_refresh_token: "Google did not allow oiee to stay connected. Nothing was changed. Connect again.",
  not_set_up: "Google sign-in is not set up for this workspace.",
  wrong_address: "Open oiee at its usual address and try again.",
  save_failed: "The connection could not be saved. Nothing was changed. Try again.",
  stale_tenant: STALE_TENANT_TEXT,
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

/** Said before the Connect button on /setup. */
export const BEFORE_CONNECT = "Google will ask you to tick 3 boxes. Tick them all so oiee can see when you're free and add bookings.";

export const PERSON_GONE_SENTENCE = "That person is no longer on your team.";

/**
 * What the Connect form shows when its person is not in this business (removed in another tab): a small plain page with a
 * way back, never JSON. The start route answers it with status 404.
 */
export function personGoneHtml(): string {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>oiee</title></head>',
    '<body style="font-family: system-ui, sans-serif; margin: 2rem; max-width: 36rem; line-height: 1.5">',
    `<p>${PERSON_GONE_SENTENCE}</p>`,
    `<p><a href="${SCHEDULING_PATH}">Back to scheduling settings</a></p>`,
    "</body></html>",
  ].join("\n");
}
