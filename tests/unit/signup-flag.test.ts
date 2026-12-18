import { afterEach, describe, expect, it, vi } from "vitest";

/** The one sign-up flag, read by the site CTA, the sign-in page, the sign-up page and the error page (the last is proved in the browser suite). */
async function withFlag(value: string | undefined) {
  vi.resetModules();
  if (value === undefined) vi.stubEnv("SITE_SIGNUP_OPEN", "");
  else vi.stubEnv("SITE_SIGNUP_OPEN", value);
  return {
    site: await import("@/lib/site"),
    signUp: (await import("@/app/auth/sign-up/page")).default,
    login: (await import("@/app/auth/login/page")).default,
  };
}
// Element types (component functions) are not text; props and children are.
const tree = (node: unknown) => JSON.stringify(node, (k, v) => (k === "type" || k === "_owner" || typeof v === "function" ? undefined : v));

afterEach(() => vi.unstubAllEnvs());

describe("SITE_SIGNUP_OPEN", () => {
  it("is off unless it is exactly true: the CTA is Talk to us, the sign-up screen is the closed card, sign-in has no create link", async () => {
    for (const off of [undefined, "TRUE"]) {
      const { site, signUp, login } = await withFlag(off);
      expect(site.SIGNUP_OPEN).toBe(false);
      expect(site.CTA.label).toBe("Talk to us");
      expect(tree(signUp())).toContain("Sign-up opens soon");
      expect(tree(login())).toContain('"signUpOpen":false');
    }
  }, 30_000);
  it("on: Get started, the sign-up form, and the create-account link on sign-in", async () => {
    const { site, signUp, login } = await withFlag("true");
    expect(site.SIGNUP_OPEN).toBe(true);
    expect(site.CTA.label).toBe("Get started");
    expect(tree(signUp())).not.toContain("Sign-up opens soon");
    expect(tree(login())).toContain('"signUpOpen":true');
  }, 30_000);
});
