/** Every sentence on the sign-up screen that is not a label, in one place (plain words, sentence case, no dashes). */
export const SIGNUP_PRICE_LINE = "No payment until you go live. Then $599 one-time setup and $299 a month with 1,000 minutes.";
export const SIGNUP_PASSWORD_HINT = "At least 12 characters, with a capital letter, a small letter and a number.";
export const SIGNUP_CLOSED_HEADING = "Sign-up opens soon";
export const SIGNUP_CLOSED_BODY = "We are not taking new accounts online yet. Email hello@oiee.io and we will set you up.";
export const SIGNUP_CLOSED_TEXT = `${SIGNUP_CLOSED_HEADING}. ${SIGNUP_CLOSED_BODY}`;
export const SIGNUP_HELP_LINE =
  "No email after a few minutes? Check your spam folder, then tap Send again. Still nothing? Write to hello@oiee.io and we will help.";
export const SIGNUP_RESENT_TEXT = "Sent again. It can take a few minutes to arrive.";
export const RESET_SENT_TEXT = "If that address has an account, we sent a link to reset your password. It can take a few minutes. Check your spam folder too.";
export const SIGNUP_RESEND_WAIT_SECONDS = 60;

export type AuthAnswer = "sent" | "bad_email" | "weak_password" | "captcha" | "too_many_from_network" | "closed" | "offline";

/**
 * The one place that decides what an auth form tells the person. Only the codes below get their own answer; every other
 * answer (a send limit, a 5xx, an address that already has an account, a code added later) reads as `sent`, so nothing
 * on screen depends on the address.
 */
export function authAnswer(failure: unknown): AuthAnswer {
  if (!failure) return "sent";
  const error = failure as { code?: string; status?: number };
  // No HTTP answer: supabase-js reports status 0, and a thrown fetch error has no status at all.
  if (error.status === 0 || (error.status === undefined && !error.code)) return "offline";
  switch (error.code) {
    case "validation_failed":
    case "email_address_invalid":
      return "bad_email";
    case "weak_password":
      return "weak_password";
    case "captcha_failed":
      return "captcha";
    case "over_request_rate_limit":
      return "too_many_from_network";
    case "signup_disabled":
      return "closed";
    default:
      return "sent";
  }
}

const ANSWER_TEXT: Record<Exclude<AuthAnswer, "sent">, string> = {
  bad_email: "Check the email address.",
  weak_password: SIGNUP_PASSWORD_HINT,
  captcha: "We couldn't check this browser. Wait a moment and try again.",
  too_many_from_network: "Too many tries from this network. Wait five minutes and try again.",
  closed: SIGNUP_CLOSED_TEXT,
  offline: "Check your connection and try again.",
};
export const authAnswerText = (answer: Exclude<AuthAnswer, "sent">) => ANSWER_TEXT[answer];

/** An empty address is refused before any Auth call. */
export const emailProblem = (email: string): "bad_email" | null => (email.trim() ? null : "bad_email");

/** Sign-in answers: a wrong login, or one of the lines that does not depend on the address; anything else is the generic line. */
export function loginErrorText(error: unknown): string {
  if ((error as { code?: string } | null)?.code === "invalid_credentials") return "Email or password is incorrect.";
  const answer = authAnswer(error);
  return answer === "captcha" || answer === "too_many_from_network" || answer === "offline" ? ANSWER_TEXT[answer] : "Sign in failed. Try again.";
}
