import { describe, expect, it } from "vitest";
import { consentLabel } from "@/components/calls/consent";

describe("consentLabel", () => {
  it("says Not recorded until a real yes or no exists", () => expect(consentLabel("unknown")).toBe("Not recorded"));
  it("says Given for a yes", () => expect(consentLabel("granted")).toBe("Given"));
  it("says Declined for a no", () => expect(consentLabel("refused")).toBe("Declined"));
});
