import type { SupabaseClient } from "@supabase/supabase-js";

type Auth = SupabaseClient["auth"];

/** What `useCaptcha()` hands over: a token is single use, so every call resets the widget. */
export interface CaptchaState {
  needsToken: boolean;
  token: string | undefined;
  reset(): void;
}

/** The widget is on but has not produced a token yet: Auth was not called. */
export const NEEDS_TOKEN = "needs_token" as const;

/** Runs one Auth call with the current token (none when the widget is off), then resets the widget. */
async function guarded<R>(c: CaptchaState, run: (captchaToken: string | undefined) => Promise<R>): Promise<R | typeof NEEDS_TOKEN> {
  if (c.needsToken) return NEEDS_TOKEN;
  try {
    return await run(c.token);
  } finally {
    c.reset();
  }
}

export const signUpWithCaptcha = (auth: Auth, c: CaptchaState, p: { email: string; password: string; data: Record<string, unknown> }) =>
  guarded(c, (captchaToken) => auth.signUp({ email: p.email, password: p.password, options: { captchaToken, data: p.data } }));

export const resendSignUpWithCaptcha = (auth: Auth, c: CaptchaState, email: string) =>
  guarded(c, (captchaToken) => auth.resend({ type: "signup", email, options: { captchaToken } }));

export const signInWithCaptcha = (auth: Auth, c: CaptchaState, email: string, password: string) =>
  guarded(c, (captchaToken) => auth.signInWithPassword({ email, password, options: { captchaToken } }));

export const resetPasswordWithCaptcha = (auth: Auth, c: CaptchaState, email: string, redirectTo: string) =>
  guarded(c, (captchaToken) => auth.resetPasswordForEmail(email, { redirectTo, captchaToken }));
