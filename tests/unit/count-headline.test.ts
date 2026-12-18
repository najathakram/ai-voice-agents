import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CountHeadline } from "@/components/today/count-headline";
import { isLive } from "@/components/today/live";

const render = (count: number, live: boolean, answered7d = 0) =>
  renderToStaticMarkup(createElement(CountHeadline, { count, answered7d, live, headingRef: null }));

describe("Today headline: the not-live state (X9)", () => {
  it("a live business with nobody waiting is all caught up, with the 7-day line", () => {
    const html = render(0, true, 4);
    expect(html).toContain("You are all caught up");
    expect(html).toContain("4 calls answered in the last 7 days.");
  });

  it("a business still being set up never reads all caught up: it says the receptionist is not answering, and points to finishing setup", () => {
    const html = render(0, false);
    expect(html).toContain("Your receptionist is not answering calls yet");
    expect(html).toContain("Finish setup to go live. Calls will show here after that.");
    expect(html).not.toContain("all caught up");
    expect(html).not.toContain("answered in the last 7 days");
  });

  it("callers who need you are shown the same way whether or not the business is live", () => {
    for (const live of [true, false]) {
      const html = render(2, live, 3);
      expect(html).toContain("callers need you");
      expect(html).toContain("3 calls answered in the last 7 days.");
    }
  });
});

describe("isLive: when Today says the receptionist is answering", () => {
  it("an active business is live", () => expect(isLive("active", 0)).toBe(true));
  it("an onboarding business with no calls is not live", () => expect(isLive("onboarding", 0)).toBe(false));
  it("an onboarding business that answered a call this week is live (test calls), so its headline is not the not-answering line", () => {
    expect(isLive("onboarding", 2)).toBe(true);
    expect(render(0, isLive("onboarding", 2), 2)).toContain("You are all caught up");
  });
});
