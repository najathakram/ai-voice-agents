import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Last7Strip } from "@/components/calls/last7-strip";
import { OUTCOME_FILTERS, outcomeHref, outcomeLabel, parseOutcome, parseSince, sinceCutoff, windowLine, zoneWords } from "@/modules/calls/outcome-filter";

const DASH = /[–—]/;

describe("the done outcome and since=7d", () => {
  it("done is a chip, labelled Done, right after Needs you", () => {
    expect(OUTCOME_FILTERS.map((f) => f.value).slice(0, 3)).toEqual(["all", "needs", "done"]);
    expect(outcomeLabel("done")).toBe("Done");
    expect(parseOutcome({ outcome: "done" })).toBe("done");
  });
  it("since takes one value, 7d, and ignores anything else", () => {
    expect(parseSince({ since: "7d" })).toBe("7d");
    expect(parseSince({ since: ["7d", "30d"] })).toBe("7d");
    for (const bad of ["30d", "7", "7D", "", "all", "1; drop", undefined]) expect(parseSince({ since: bad })).toBeNull();
    expect(parseSince({})).toBeNull();
  });
  it("builds the three strip links", () => {
    expect(outcomeHref("all", "", null, "7d")).toBe("/calls?since=7d");
    expect(outcomeHref("needs", "", null, "7d")).toBe("/calls?outcome=needs&since=7d");
    expect(outcomeHref("done", "", null, "7d")).toBe("/calls?outcome=done&since=7d");
    expect(outcomeHref("needs", "pat", "abc", "7d")).toBe("/calls?outcome=needs&since=7d&q=pat&cursor=abc");
    expect(outcomeHref("needs", "")).toBe("/calls?outcome=needs");
  });
  it("cuts the window 7 days before the clock reading", () => {
    expect(sinceCutoff(Date.parse("2026-12-11T19:00:00Z"))).toBe("2026-12-04T19:00:00.000Z");
  });
  it("says the zone in sentence case, the one wording for the strip and the export dialog", () => {
    expect(zoneWords("America/New_York")).toBe("Eastern time");
    expect(zoneWords("America/Chicago")).toBe("Central time");
    expect(zoneWords("America/Los_Angeles")).toBe("Pacific time");
  });
  it("says the dates and the zone in the business's own words", () => {
    expect(windowLine(Date.parse("2026-12-11T19:00:00Z"), "America/New_York")).toBe("Dec 4 to Dec 11, Eastern time.");
    // Late evening in New York is already the next day in UTC: the dates are the business's own days.
    expect(windowLine(Date.parse("2026-12-11T03:00:00Z"), "America/New_York")).toBe("Dec 3 to Dec 10, Eastern time.");
    expect(windowLine(Date.parse("2026-12-11T19:00:00Z"), "America/Los_Angeles")).toBe("Dec 4 to Dec 11, Pacific time.");
  });
});

describe("the strip", () => {
  const data = { answered: 12, needsYou: 3, done: 7, jobs: 4, visits: 2, now: Date.parse("2026-12-11T19:00:00Z") };
  const html = renderToStaticMarkup(createElement(Last7Strip, { data, windowText: windowLine(data.now, "America/New_York") }));
  it("shows five counts with their words and the window line", () => {
    for (const label of ["answered", "need you", "done", "jobs from calls", "confirmed visits"]) expect(html).toContain(label);
    expect(html).toContain("Dec 4 to Dec 11, Eastern time.");
    expect(html).toContain("Last 7 days");
  });
  it("links only the three counts whose list shows the same number", () => {
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(["/calls?since=7d", "/calls?outcome=needs&amp;since=7d", "/calls?outcome=done&amp;since=7d"]);
  });
  it("explains the done count in one line", () => {
    expect(html).toContain("Done includes calls marked as spam.");
  });
  it("has counts only: no percentages, no dashes", () => {
    expect(html).not.toContain("%");
    expect(html).not.toMatch(DASH);
  });
});
