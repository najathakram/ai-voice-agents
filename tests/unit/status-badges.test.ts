import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DetailsBadge } from "@/components/calls/status-badges";
import { DelayedNote } from "@/components/ops/delayed-note";
import { detailsStillComing } from "@/modules/ops/thresholds";

const now = Date.parse("2026-12-11T12:00:00Z");
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const html = (pending: boolean) => renderToStaticMarkup(createElement(DetailsBadge, { pending }));

describe("DetailsBadge", () => {
  it("a call without full snapshot after 1 hour says Details still coming; at 59 minutes it does not", () => {
    expect(html(detailsStillComing({ hasFullSnapshot: false, sortAt: ago(61) }, now))).toContain("Details still coming");
    expect(html(detailsStillComing({ hasFullSnapshot: false, sortAt: ago(59) }, now))).toBe("");
  });

  it("a complete call shows nothing", () => {
    expect(html(detailsStillComing({ hasFullSnapshot: true, sortAt: ago(500) }, now))).toBe("");
  });
});

describe("DelayedNote", () => {
  it("renders nothing when normal (never 'Up to date' or 'Not checked yet')", () => {
    expect(renderToStaticMarkup(createElement(DelayedNote, { delayed: false }))).toBe("");
  });

  it("renders the ruled sentence with an icon, and is not a live region", () => {
    const out = renderToStaticMarkup(createElement(DelayedNote, { delayed: true }));
    expect(out).toContain("New calls are taking longer than usual to show here.");
    expect(out).toContain("<svg");
    expect(out).toContain('aria-hidden="true"');
    expect(out).not.toMatch(/aria-live|role="(status|alert)"/);
  });
});
