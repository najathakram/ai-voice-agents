import { describe, expect, it } from "vitest";
import { escapeHtml, safeLinkHref } from "@/lib/html-escape";

describe("escapeHtml", () => {
  it("escapes all five significant characters, including the apostrophe", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });

  it("accepts a number", () => {
    expect(escapeHtml(42)).toBe("42");
  });
});

describe("safeLinkHref", () => {
  it.each(["https://app.example.com/reset?token=ab12", "http://localhost:3001/x"])("passes %s through", (url) => {
    expect(safeLinkHref(url)).toBe(url);
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "  javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "mailto:someone@example.com",
    "/relative/path",
    "www.example.com/no-scheme",
    "",
  ])("refuses %j", (url) => {
    expect(safeLinkHref(url)).toBeNull();
  });
});
