import { describe, expect, it } from "vitest";
import { searchClauses, searchSummary } from "@/modules/customers/search";

describe("searchClauses", () => {
  it("keeps an apostrophe in the name part", () => expect(searchClauses("o'brien")).toBe("name.ilike.*o'brien*"));
  it("reads a curly apostrophe as a straight one", () => expect(searchClauses("O\u2019Brien")).toBe("name.ilike.*O'Brien*"));
  it("still drops reserved characters", () => expect(searchClauses('a,b)("*%_')).toBe("name.ilike.*a b*"));
  it("adds a phone clause from three or more digits", () => expect(searchClauses("(555) 0142")).toBe("phone_e164.like.*5550142*,other_phones.like.*5550142*"));
  it("is null for empty text", () => expect(searchClauses("  ")).toBeNull());
});

describe("searchSummary", () => {
  it("says how many and what was searched", () => expect(searchSummary(12, false, "o'brien")).toBe(`12 customers matching "o'brien"`));
  it("uses the singular for one", () => expect(searchSummary(1, false, "sam")).toBe(`1 customer matching "sam"`));
  it("says more than 50 when cut off", () => expect(searchSummary(50, true, "sam")).toBe(`More than 50 customers matching "sam"`));
});
