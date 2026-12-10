import { describe, expect, it } from "vitest";
import { parseCallSearch, SEARCH_TOO_SHORT } from "@/modules/calls/search";

describe("parseCallSearch (A5: name or number, honest about short input)", () => {
  it("nothing typed is no search", () => {
    expect(parseCallSearch("")).toEqual({ kind: "none" });
    expect(parseCallSearch("   ")).toEqual({ kind: "none" });
    expect(parseCallSearch(undefined)).toEqual({ kind: "none" });
  });

  it.each(["1", "55", "ab", "5 a", "a-b"])("%j is too short and says so", (q) => {
    expect(parseCallSearch(q)).toEqual({ kind: "short" });
  });

  it("says what to type", () => {
    expect(SEARCH_TOO_SHORT).toBe("Type at least 3 digits or letters");
  });

  it("3 digits searches the number", () => {
    expect(parseCallSearch("(555) 010-0100")).toEqual({ kind: "search", shown: "(555) 010-0100", digits: "5550100100", text: null });
  });

  it("3 letters searches the name, and keeps an apostrophe", () => {
    expect(parseCallSearch("  O'Brien ")).toEqual({ kind: "search", shown: "O'Brien", digits: null, text: "O'Brien" });
  });

  it("drops characters that mean something to the filter", () => {
    const r = parseCallSearch("ann,(x).%_*");
    expect(r).toMatchObject({ kind: "search", text: "annx." });
  });
});
