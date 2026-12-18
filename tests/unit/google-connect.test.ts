import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GOOGLE_OUTCOMES,
  STATE_COOKIE,
  STATE_PATH,
  googleOutcomeSentence,
  googleRedirectUri,
  googleResultHref,
  hashNonce,
  isGoogleOutcome,
  newNonce,
  nonceMatches,
  personGoneHtml,
  setGoogleHttpForTests,
  startRequestGate,
  stateCookieOptions,
  testSeamAllowed,
} from "@/modules/scheduling/connect";

/** S6 B8: the pure pieces of the Google connect flow (nonce, hash, constant-time compare, cookie, redirect uri, words). */

describe("nonce and hash", () => {
  it("is 32 random bytes as base64url: 43 characters, never repeated, URL safe", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const n = newNonce();
      expect(n).toMatch(/^[A-Za-z0-9_-]{43}$/);
      seen.add(n);
    }
    expect(seen.size).toBe(50);
  });

  it("is stored as the lowercase hex sha256 of the nonce text (64 characters), never the nonce itself", () => {
    const n = newNonce();
    const h = hashNonce(n);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).toBe(createHash("sha256").update(n).digest("hex"));
    expect(h).not.toContain(n);
    expect(hashNonce(n)).toBe(h);
    expect(hashNonce(`${n}x`)).not.toBe(h);
  });
});

describe("nonceMatches (cookie against the state parameter, constant time)", () => {
  const n = newNonce();
  it("accepts equal values only", () => {
    expect(nonceMatches(n, n)).toBe(true);
    expect(nonceMatches(n, newNonce())).toBe(false);
    expect(nonceMatches(n, `${n}x`)).toBe(false);
    expect(nonceMatches(n, n.slice(0, -1))).toBe(false);
  });
  it("refuses a missing or empty side without throwing on unequal lengths", () => {
    expect(nonceMatches(undefined, n)).toBe(false);
    expect(nonceMatches(n, null)).toBe(false);
    expect(nonceMatches("", "")).toBe(false);
    expect(nonceMatches(undefined, null)).toBe(false);
    expect(nonceMatches("a", "bb")).toBe(false);
  });
});

describe("state cookie", () => {
  it("is HttpOnly, Secure, SameSite=Lax, scoped to the Google path, ten minutes", () => {
    // The __Secure- prefix makes a browser refuse a cookie of this name that was not set over https (cookie tossing). __Host- is not
    // possible: it needs Path=/, and this cookie stays scoped to the Google path.
    expect(STATE_COOKIE).toBe("__Secure-oiee_google_state");
    expect(STATE_COOKIE.startsWith("__Secure-")).toBe(true);
    expect(stateCookieOptions().secure).toBe(true);
    expect(STATE_PATH).toBe("/api/integrations/google");
    expect(stateCookieOptions()).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/api/integrations/google", maxAge: 600 });
  });
});

describe("redirect uri (from the environment, never from the request; L-009)", () => {
  it("is the fixed callback under APP_BASE_URL", () => {
    expect(googleRedirectUri("https://oiee.example")).toBe("https://oiee.example/api/integrations/google/callback");
    expect(googleRedirectUri("https://oiee.example/")).toBe("https://oiee.example/api/integrations/google/callback");
  });
  it("is null when APP_BASE_URL is missing or not an https or local http origin", () => {
    expect(googleRedirectUri(undefined)).toBeNull();
    expect(googleRedirectUri("")).toBeNull();
    expect(googleRedirectUri("not a url")).toBeNull();
    expect(googleRedirectUri("javascript:alert(1)")).toBeNull();
    expect(googleRedirectUri("http://evil.example")).toBeNull();
    expect(googleRedirectUri("http://localhost:3000")).toBe("http://localhost:3000/api/integrations/google/callback");
  });
});

describe("outcome codes and their words", () => {
  it("every code has a plain sentence: sentence case, no en or em dash, no placeholder, no secret-looking text", () => {
    for (const code of GOOGLE_OUTCOMES) {
      const text = googleOutcomeSentence(code);
      expect(text.length).toBeGreaterThan(10);
      expect(text).toMatch(/^[A-Z]/);
      expect(text).toMatch(/[.]$/);
      expect(text).not.toMatch(/[–—]/);
      expect(text).not.toMatch(/undefined|null|\{|\}/);
    }
  });
  it("says the missing scope sentence exactly as the decision words it", () => {
    expect(googleOutcomeSentence("missing_scope")).toBe("Google needs all 3 boxes ticked. Press Connect Google Calendar and tick every box.");
    expect(googleOutcomeSentence("not_set_up")).toBe("Google sign-in is not set up for this workspace.");
  });
  it("accepts only known codes from the address, and builds the result address from one", () => {
    expect(isGoogleOutcome("connected")).toBe(true);
    expect(isGoogleOutcome("<script>")).toBe(false);
    expect(isGoogleOutcome(undefined)).toBe(false);
    expect(isGoogleOutcome(["connected"])).toBe(false);
    expect(googleResultHref("consent_refused")).toBe("/settings/scheduling?google=consent_refused");
  });
});

describe("start request gate (m4, m7 item 2): who may post the Connect form", () => {
  const BASE = "https://oiee.example";
  const gate = (over: Partial<Parameters<typeof startRequestGate>[0]> = {}) =>
    startRequestGate({ origin: null, secFetchSite: null, appBaseUrl: BASE, ...over });

  it("accepts the usual address as Origin", () => {
    expect(gate({ origin: BASE })).toBe("ok");
    expect(gate({ origin: BASE, appBaseUrl: `${BASE}/` })).toBe("ok");
  });
  it("accepts Sec-Fetch-Site same-origin when there is no Origin header", () => {
    expect(gate({ secFetchSite: "same-origin" })).toBe("ok");
  });
  it("an Origin that differs from APP_BASE_URL is wrong_address, even when the browser calls it same-origin (a second host of ours)", () => {
    expect(gate({ origin: "https://www.oiee.example" })).toBe("wrong_address");
    expect(gate({ origin: "https://www.oiee.example", secFetchSite: "same-origin" })).toBe("wrong_address");
    expect(gate({ origin: "https://evil.example", secFetchSite: "cross-site" })).toBe("wrong_address");
    expect(gate({ origin: "null" })).toBe("wrong_address");
  });
  it("a POST with neither a matching Origin nor same-origin is refused", () => {
    expect(gate()).toBe("refused");
    expect(gate({ secFetchSite: "cross-site" })).toBe("refused");
    expect(gate({ secFetchSite: "same-site" })).toBe("refused");
    expect(gate({ secFetchSite: "none" })).toBe("refused");
    expect(gate({ secFetchSite: "" })).toBe("refused");
  });
  it("a missing or malformed APP_BASE_URL is not_set_up, never a thrown error and never wrong_address", () => {
    for (const bad of [undefined, "", "not a url", "http://evil.example", "javascript:alert(1)"]) {
      expect(() => gate({ origin: BASE, appBaseUrl: bad })).not.toThrow();
      expect(gate({ origin: BASE, appBaseUrl: bad })).toBe("not_set_up");
      expect(gate({ secFetchSite: "same-origin", appBaseUrl: bad })).toBe("not_set_up");
    }
  });
});

describe("wrong_address has its own code and sentence (m4)", () => {
  it("is a known outcome with the sentence the lead gave", () => {
    expect(isGoogleOutcome("wrong_address")).toBe(true);
    expect(googleOutcomeSentence("wrong_address")).toBe("Open oiee at its usual address and try again.");
    expect(googleResultHref("wrong_address")).toBe("/settings/scheduling?google=wrong_address");
  });
});

describe("the person is gone (m6): a small plain HTML page, never JSON", () => {
  it("says it in words and links back to the scheduling settings", () => {
    const html = personGoneHtml();
    expect(html).toContain("That person is no longer on your team.");
    expect(html).toContain('href="/settings/scheduling"');
    expect(html).toMatch(/^<!doctype html>/i);
    expect(() => JSON.parse(html)).toThrow();
    expect(html).not.toMatch(/[–—]/);
    expect(html).not.toContain("not_found");
  });
});

describe("test seam guard (m7 item 3)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setGoogleHttpForTests(null);
  });

  it("is allowed only when NODE_ENV is test, or APP_ENV is local or test", () => {
    expect(testSeamAllowed({ NODE_ENV: "test" })).toBe(true);
    expect(testSeamAllowed({ NODE_ENV: "production", APP_ENV: "local" })).toBe(true);
    expect(testSeamAllowed({ NODE_ENV: "production", APP_ENV: "test" })).toBe(true);
    expect(testSeamAllowed({ NODE_ENV: "development", APP_ENV: "local" })).toBe(true);
  });
  it("is refused in production, in staging and when nothing says where we are running", () => {
    expect(testSeamAllowed({ NODE_ENV: "production", APP_ENV: "production" })).toBe(false);
    expect(testSeamAllowed({ NODE_ENV: "production", APP_ENV: "staging" })).toBe(false);
    expect(testSeamAllowed({ NODE_ENV: "production" })).toBe(false);
    expect(testSeamAllowed({ NODE_ENV: "development", APP_ENV: "staging" })).toBe(false);
    expect(testSeamAllowed({})).toBe(false);
  });
  it("setGoogleHttpForTests throws where it is refused and works where it is allowed", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_ENV", "staging");
    expect(() => setGoogleHttpForTests({})).toThrow("test seam refused");
    vi.stubEnv("APP_ENV", "local");
    expect(() => setGoogleHttpForTests({})).not.toThrow();
    vi.stubEnv("APP_ENV", "");
    vi.stubEnv("NODE_ENV", "test");
    expect(() => setGoogleHttpForTests({})).not.toThrow();
  });
});
