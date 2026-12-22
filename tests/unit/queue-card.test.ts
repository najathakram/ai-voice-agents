import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QueueCard, type QueueItem } from "@/components/today/queue-card";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: never }) => createElement("a", { href }, children),
}));

const base: QueueItem = {
  id: "c1", ids: ["c1"], open: [{ id: "c1", followUpStatus: "needs_action" }], telHref: null, name: null, number: "+1 555 0100",
  time: "11:02", reason: null, summary: "Wants a quote", callCount: 1, status: "completed", disposition: "unknown", followUpStatus: "none",
};
const html = (over: Partial<QueueItem>) =>
  renderToStaticMarkup(createElement(QueueCard, { item: { ...base, ...over }, href: "/calls/c1", selected: false, leaving: false, onSelect: () => {}, onDone: () => {} }));
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("QueueCard heads the card with the customer's name (F01)", () => {
  it("a linked caller: the name heads the card and the number comes second", () => {
    const out = html({ name: "Omar Ali" });
    expect(out).toMatch(/<span class="truncate">Omar Ali<\/span>/);
    expect(out).toContain("+1 555 0100");
    expect(out.indexOf("Omar Ali")).toBeLessThan(out.indexOf("+1 555 0100"));
  });
  it("no name known: the number heads the card, once", () => {
    const out = html({});
    expect(out).toMatch(/<span class="truncate">\+1 555 0100<\/span>/);
    expect(count(out, "+1 555 0100")).toBe(1);
  });
});

describe("QueueCard with no summary", () => {
  it("says none yet for an ordinary call, and none kept for a refused one (Q88)", () => {
    expect(html({ summary: null })).toContain("No summary yet");
    const refused = html({ summary: null, refused: true });
    expect(refused).toContain("No summary kept");
    expect(refused).not.toContain("No summary yet");
  });
});

describe("QueueCard says why once", () => {
  it("callback: the need line only, not the disposition badge", () => {
    const out = html({ reason: "callback", disposition: "callback_requested" });
    expect(count(out, "Asked for a call back")).toBe(1);
    expect(out).not.toContain("Callback requested");
  });

  it("urgent: one urgent need line and no Urgent badge", () => {
    const out = html({ reason: "urgent" });
    expect(count(out, "Urgent call. Call them back now.")).toBe(1);
    expect(out).toContain("text-urgent");
    expect(count(out, "Urgent")).toBe(1);
  });

  it("failed: no Call failed badge", () => {
    expect(html({ reason: "failed", status: "failed" })).not.toContain("Call failed");
  });

  it("no reason: shows the disposition and no Done button", () => {
    const out = html({ disposition: "booked" });
    expect(out).toContain("Booked");
    expect(out).not.toContain("Done");
  });

  it("the Call link is the tinted button", () => {
    expect(html({ telHref: "tel:+15550100" })).toMatch(/<a(?=[^>]*data-variant="tinted")(?=[^>]*aria-label="Call )/);
  });
});
