/** Cloudflare Turnstile loads its script and iframe from this one origin (CSP script-src and frame-src). */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/**
 * A production build with no public site key would ship forms that send no token, which locks out every password login
 * once captcha is on in Supabase Auth. Other environments (local, CI, preview) may run without the widget.
 */
export function assertTurnstileKeyForProduction(env: Record<string, string | undefined>): void {
  if (env.VERCEL_ENV === "production" && !env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim()) {
    throw new Error("NEXT_PUBLIC_TURNSTILE_SITE_KEY is required for a production build (see docs/09-operations.md).");
  }
}
