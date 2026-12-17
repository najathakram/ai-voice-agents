/** Every sentence on the sign-up screen that is not a label, in one place (plain words, sentence case, no dashes). */
export const SIGNUP_PRICE_LINE = "No payment until you go live. Then $599 one-time setup and $299 a month with 1,000 minutes.";
export const SIGNUP_PASSWORD_HINT = "At least 12 characters, with a capital letter, a small letter and a number.";
export const SIGNUP_CLOSED_TEXT = "Sign-up is not open yet.";
export const SIGNUP_MAIL_FAILED_TEXT = "We couldn't send the email. Try again in a few minutes.";
export const SIGNUP_RESEND_WAIT_SECONDS = 60;

/** Auth says so when the address already has an account. That is shown as the same "Check your email" screen, never as an error. */
export const isExistingAccount = (code: string | undefined) => code === "user_already_exists" || code === "email_exists" || code === "identity_already_exists";

/** Plain answer to a failed sign-up, from the Auth error code. Nothing here says whether an address already has an account. */
export function signUpErrorText(code: string | undefined): string {
  switch (code) {
    case "signup_disabled":
      return SIGNUP_CLOSED_TEXT;
    case "weak_password":
      return SIGNUP_PASSWORD_HINT;
    case "validation_failed":
    case "email_address_invalid":
      return "Check the email address.";
    default:
      return SIGNUP_MAIL_FAILED_TEXT;
  }
}
