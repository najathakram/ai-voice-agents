import { describe, expect, it } from "vitest";
import { safeRedirectPath, signInPathFor } from "@/lib/safe-redirect";

describe("safeRedirectPath (fixes upstream open redirect, ADR-001)", () => {
  it.each([
    ["/calls", "/calls"],
    ["/calls/abc?tab=transcript#t1", "/calls/abc?tab=transcript#t1"],
    ["/", "/"],
  ])("keeps same-origin path %s", (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected);
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    String.raw`/\evil.example`,
    String.raw`\\evil.example`,
    "javascript:alert(1)",
    "calls",
    "/\u0000x",
    "",
  ])("rejects %j", (input) => {
    expect(safeRedirectPath(input, "/home")).toBe("/home");
  });

  it("keeps percent-encoded CR/LF encoded (no header injection)", () => {
    const out = safeRedirectPath("/%0d%0aSet-Cookie:x");
    expect(out).not.toMatch(/[\r\n]/);
    expect(out.startsWith("/")).toBe(true);
  });

  it("returns fallback for null and undefined", () => {
    expect(safeRedirectPath(null)).toBe("/");
    expect(safeRedirectPath(undefined, "/x")).toBe("/x");
  });
});

describe("safeRedirectPath after URL normalization (security review finding 1)", () => {
  it.each(["/.//evil.com", "/..//evil.com", "/a/..//evil.com", "/%2e//evil.com", "/%2E%2E//evil.com", "/./\evil.com"])(
    "rejects %s, which normalizes to a protocol-relative URL",
    (candidate) => {
      expect(safeRedirectPath(candidate)).toBe("/");
    },
  );
  it("still allows ordinary nested paths and queries", () => {
    expect(safeRedirectPath("/calls/abc?followUp=needs_action")).toBe("/calls/abc?followUp=needs_action");
  });
});

describe("safeRedirectPath hostile inputs after sign-in (A7)", () => {
  it.each([
    ["//evil.example"],
    [String.raw`/\evil.example`],
    ["https://evil.example"],
    ["/%2F%2Fevil.example"],
    ["/%2f%5cevil.example"],
    ["/calls\nSet-Cookie: x=1"],
    [`/${"a".repeat(600)}`],
  ])("lands on Today for %j", (input) => {
    expect(safeRedirectPath(input)).toBe("/");
  });

  it("keeps an encoded slash inside a query value", () => {
    expect(safeRedirectPath("/calls?q=a%2Fb")).toBe("/calls?q=a%2Fb");
  });
});

describe("signInPathFor (A7)", () => {
  it("carries a safe path and query through sign-in", () => {
    expect(signInPathFor("/calls/abc", "?tab=transcript")).toBe("/auth/login?next=%2Fcalls%2Fabc%3Ftab%3Dtranscript");
  });
  it("sends Today and hostile paths to plain sign-in", () => {
    expect(signInPathFor("/", "")).toBe("/auth/login");
    expect(signInPathFor("//evil.example", "")).toBe("/auth/login");
    expect(signInPathFor("/%2F%2Fevil.example", "")).toBe("/auth/login");
  });
});

describe("safeRedirectPath never returns into the auth pages (review of 9b59f5a)", () => {
  it("sends /auth targets to the fallback", () => {
    for (const p of ["/auth/login", "/auth/login?next=/calls", "/auth/error?reason=no_membership", "/AUTH/error", "/auth"]) {
      expect(safeRedirectPath(p)).toBe("/");
    }
  });
  it("still allows a page whose name only starts with auth", () => {
    expect(safeRedirectPath("/authors")).toBe("/authors");
  });
});
