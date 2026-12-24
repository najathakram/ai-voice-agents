import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  NEEDS_TOKEN,
  resendSignUpWithCaptcha,
  resetPasswordWithCaptcha,
  signInWithCaptcha,
  signUpWithCaptcha,
  type CaptchaState,
} from "@/lib/auth-captcha";

type Auth = SupabaseClient["auth"];
const refused = { error: { code: "captcha_failed", status: 400 } };
const ok = { error: null };

/** Fake Auth: a missing or already used token is refused with captcha_failed, as GoTrue does. Sync, records every token. */
function fakeAuth(refuseFirst = false) {
  const used = new Set<string>();
  const seen: (string | undefined)[] = [];
  let calls = 0;
  const check = (token: string | undefined) => {
    calls += 1;
    seen.push(token);
    if (!token || used.has(token) || (refuseFirst && calls === 1)) {
      if (token) used.add(token);
      return refused;
    }
    used.add(token);
    return ok;
  };
  const auth = {
    signUp: async (p: { options?: { captchaToken?: string } }) => check(p.options?.captchaToken),
    resend: async (p: { options?: { captchaToken?: string } }) => check(p.options?.captchaToken),
    signInWithPassword: async (p: { options?: { captchaToken?: string } }) => check(p.options?.captchaToken),
    resetPasswordForEmail: async (_e: string, o?: { captchaToken?: string }) => check(o?.captchaToken),
  } as unknown as Auth;
  return { auth, seen, calls: () => calls };
}

/** A widget stand-in: with a site key it hands out a fresh token on every reset; without one there is never a token. */
function widget(siteKey: boolean): CaptchaState & { resets: number } {
  let n = 1;
  const state = {
    resets: 0,
    token: siteKey ? "tok-1" : (undefined as string | undefined),
    get needsToken() {
      return siteKey && !this.token;
    },
    reset() {
      this.resets += 1;
      this.token = undefined;
      if (siteKey) this.token = `tok-${++n}`;
    },
  };
  return state;
}

const calls = {
  "sign-up": (a: Auth, c: CaptchaState) => signUpWithCaptcha(a, c, { email: "a@example.test", password: "x", data: {} }),
  "sign-up Send again": (a: Auth, c: CaptchaState) => resendSignUpWithCaptcha(a, c, "a@example.test"),
  login: (a: Auth, c: CaptchaState) => signInWithCaptcha(a, c, "a@example.test", "x"),
  reset: (a: Auth, c: CaptchaState) => resetPasswordWithCaptcha(a, c, "a@example.test", "https://app.example.test/auth/update-password"),
  "reset Send again": (a: Auth, c: CaptchaState) => resetPasswordWithCaptcha(a, c, "a@example.test", "https://app.example.test/auth/update-password"),
};

describe.each(Object.entries(calls))("%s", (_name, call) => {
  it("sends the widget token, then a different one on the next submit after a refusal", async () => {
    const { auth, seen } = fakeAuth(true);
    const c = widget(true);
    expect(await call(auth, c)).toEqual(refused);
    expect(await call(auth, c)).toEqual(ok);
    expect(seen).toEqual(["tok-1", "tok-2"]);
    expect(c.resets).toBe(2);
  });

  it("makes no Auth call while the widget has no token", async () => {
    const { auth, calls: n } = fakeAuth();
    const c = widget(true);
    c.token = undefined;
    expect(await call(auth, c)).toBe(NEEDS_TOKEN);
    expect(n()).toBe(0);
  });

  it("sends no token when there is no site key", async () => {
    const { auth, seen } = fakeAuth();
    const c = widget(false);
    await call(auth, c);
    expect(seen).toEqual([undefined]);
  });
});
