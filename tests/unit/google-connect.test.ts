import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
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
  stateCookieOptions,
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
    expect(STATE_COOKIE).toBe("oiee_google_state");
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
    expect(googleOutcomeSentence("missing_scope")).toBe("Google did not give access to your calendar. Connect again and allow all options.");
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
