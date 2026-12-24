import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { TURNSTILE_ORIGIN, assertTurnstileKeyForProduction } from "@/lib/turnstile-config";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

// Synthetic placeholder, not a real key.
const FAKE_KEY = "test-site-key";

describe("production build guard", () => {
  it("refuses a production build with no site key", () => {
    expect(() => assertTurnstileKeyForProduction({ VERCEL_ENV: "production" })).toThrow(/NEXT_PUBLIC_TURNSTILE_SITE_KEY/);
    expect(() => assertTurnstileKeyForProduction({ VERCEL_ENV: "production", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "  " })).toThrow();
  });
  it("lets production build with a key, and other environments build without one", () => {
    expect(() => assertTurnstileKeyForProduction({ VERCEL_ENV: "production", NEXT_PUBLIC_TURNSTILE_SITE_KEY: FAKE_KEY })).not.toThrow();
    expect(() => assertTurnstileKeyForProduction({ VERCEL_ENV: "preview" })).not.toThrow();
    expect(() => assertTurnstileKeyForProduction({})).not.toThrow();
  });
});

describe("CSP", () => {
  it("lets the Turnstile script and iframe load, and nothing else frame", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const csp = rules.find((r) => r.source === "/:path*")?.headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
    const dir = (name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";
    expect(dir("script-src")).toContain(TURNSTILE_ORIGIN);
    expect(dir("frame-src").split(" ").slice(1)).toEqual([TURNSTILE_ORIGIN]);
  });
});

describe("useCaptcha", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  async function probe() {
    const { useCaptcha } = await import("@/components/auth/captcha");
    let seen: { needsToken: boolean; token: string | undefined } | undefined;
    const Probe = () => {
      const c = useCaptcha();
      seen = { needsToken: c.needsToken, token: c.token };
      return createElement("div", null, c.widget);
    };
    const html = renderToStaticMarkup(createElement(Probe));
    return { html, seen };
  }
  it("renders no widget and never asks for a token when no site key is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    const { html, seen } = await probe();
    expect(html).toBe("<div></div>");
    expect(seen).toEqual({ needsToken: false, token: undefined });
  });
  it("renders the widget and holds the form until a token arrives when a site key is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", FAKE_KEY);
    const { html, seen } = await probe();
    expect(html).not.toBe("<div></div>");
    expect(seen).toEqual({ needsToken: true, token: undefined });
  });

  // A token is single use: without the widget's own reset, one wrong password would leave the person with no token.
  it("takes the widget's token, and reset, expiry and an error each clear it", async () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", FAKE_KEY);
    const { useCaptcha } = await import("@/components/auth/captcha");
    const widgetReset = vi.fn();
    const clear = {
      reset: (c: ReturnType<typeof useCaptcha>) => c.reset(),
      expire: (c: ReturnType<typeof useCaptcha>) => c.widget?.props.onExpire(),
      error: (c: ReturnType<typeof useCaptcha>) => c.widget?.props.onError(),
    };
    for (const [name, run] of Object.entries(clear)) {
      const seen: [string | undefined, boolean][] = [];
      // Each state change made while rendering renders the probe again with the new state.
      const Probe = () => {
        const c = useCaptcha();
        seen.push([c.token, c.needsToken]);
        c.widget!.props.ref.current = { reset: widgetReset };
        if (seen.length === 1) c.widget!.props.onSuccess("token-1");
        if (seen.length === 2) run(c);
        return null;
      };
      renderToStaticMarkup(createElement(Probe));
      expect(seen, name).toEqual([[undefined, true], ["token-1", false], [undefined, true]]);
    }
    expect(widgetReset).toHaveBeenCalledTimes(1);
  });
});

// A form that drops the widget would never get a token, so nobody could sign in once a key is set.
describe("public auth forms", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  const forms: [string, () => Promise<ReactElement>][] = [
    ["sign-in", async () => createElement((await import("@/components/login-form")).LoginForm, { signUpOpen: false })],
    ["sign-up", async () => createElement((await import("@/components/sign-up-form")).SignUpForm)],
    ["reset", async () => createElement((await import("@/components/forgot-password-form")).ForgotPasswordForm)],
  ];
  it.each(forms)("%s shows the widget only when a site key is set", async (_name, form) => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    expect(renderToStaticMarkup(await form())).not.toContain("cf-turnstile");
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", FAKE_KEY);
    expect(renderToStaticMarkup(await form())).toContain("cf-turnstile");
  });
});
