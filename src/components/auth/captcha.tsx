"use client";

import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { useCallback, useRef, useState } from "react";

/** Public by design. Empty: no widget, no token, and Supabase Auth must have captcha off. */
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ?? "";

/**
 * Cloudflare Turnstile for the public auth forms. A token is single use, so call `reset()` after every Auth call that
 * carried one. `needsToken` is true when the widget is on but has not produced a token yet: the form must not call Auth.
 */
export function useCaptcha() {
  const ref = useRef<TurnstileInstance>(null);
  const [token, setToken] = useState<string | undefined>();
  const reset = useCallback(() => {
    setToken(undefined);
    ref.current?.reset();
  }, []);
  const widget = SITE_KEY ? (
    <Turnstile
      ref={ref}
      siteKey={SITE_KEY}
      onSuccess={setToken}
      onExpire={() => setToken(undefined)}
      onError={() => setToken(undefined)}
      options={{ refreshExpired: "auto" }}
    />
  ) : null;
  return { widget, token, reset, needsToken: Boolean(SITE_KEY) && !token };
}
