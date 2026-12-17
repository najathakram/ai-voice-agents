import { describe, expect, it } from "vitest";
import { errorMessage } from "@/app/auth/error/messages";

describe("the sign-in error page words (Q83 M7)", () => {
  it("a suspended business is called suspended and points to oiee support, not to an administrator", () => {
    const text = errorMessage("no_membership", true);
    expect(text).toMatch(/suspended/);
    expect(text).toMatch(/[Cc]ontact us/);
    expect(text).not.toMatch(/administrator/);
  });
  it("no business at all keeps the general words, and the other reasons are unchanged", () => {
    expect(errorMessage("no_membership", false)).toBe("Your account is not linked to an active business. Ask the person who invited you, or contact us if you think this is a mistake.");
    expect(errorMessage("link_missing", false)).toMatch(/incomplete/);
    expect(errorMessage("nope", false)).toBe("Something went wrong while signing you in.");
    expect(errorMessage(undefined, false)).toBe("Something went wrong while signing you in.");
  });
});
