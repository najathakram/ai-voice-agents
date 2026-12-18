import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { TURNSTILE_ORIGIN, assertTurnstileKeyForProduction } from "@/lib/turnstile-config";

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
});
