import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "@/lib/safe-redirect";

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
