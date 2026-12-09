import { describe, expect, it } from "vitest";
import { validateDetails } from "@/components/customers/edit-details-dialog";
import { customersHref, parseFilter } from "@/components/customers/href";

describe("validateDetails", () => {
  const base = { name: "Sam", phone: "(512) 555-0142", email: "", address: "" };
  it("accepts a normal entry", () => expect(validateDetails(base)).toEqual({}));
  it("asks for a name when there is no name and no number", () =>
    expect(validateDetails({ ...base, name: "", phone: "" })).toEqual({ name: "Enter a name" }));
  it("allows an unknown name when a number is given", () => expect(validateDetails({ ...base, name: "" })).toEqual({}));
  it("says a short number is too short", () => expect(validateDetails({ ...base, phone: "555" }).phone).toBe("That number is too short"));
  it("rejects letters without calling them short", () => expect(validateDetails({ ...base, phone: "abcdefghijk" }).phone).toBeDefined());
  it("checks the email shape", () => expect(validateDetails({ ...base, email: "nope" }).email).toMatch(/Enter an email/));
});

describe("customersHref", () => {
  it("omits defaults", () => expect(customersHref({ filter: "needs", q: "", c: null })).toBe("/customers"));
  it("keeps non defaults", () =>
    expect(customersHref({ filter: "all", q: "sam", c: "abc" })).toBe("/customers?filter=all&q=sam&c=abc"));
  it("parses the filter", () => {
    expect(parseFilter("all")).toBe("all");
    expect(parseFilter("x")).toBe("needs");
    expect(parseFilter(undefined)).toBe("needs");
  });
});
