import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS } from "@/app/(app)/settings/sections";
import { forwardingCodes, forwardingNumber } from "@/modules/settings/forwarding";

describe("forwardingNumber", () => {
  it("is the oiee number of the first row that has one, shown the way people dial it", () => {
    expect(forwardingNumber([{ forwarding_did: null }, { forwarding_did: "+15125550142" }])).toEqual({ e164: "+15125550142", display: "(512) 555-0142", dial: "5125550142" });
  });
  it("is null when no number is mapped yet (no rows, or rows without our number)", () => {
    expect(forwardingNumber([])).toBeNull();
    expect(forwardingNumber([{ forwarding_did: null }])).toBeNull();
  });
  it("keeps a non-US number in full international form", () => {
    expect(forwardingNumber([{ forwarding_did: "+442071838750" }])?.dial).toBe("+442071838750");
  });
});

describe("forwardingCodes", () => {
  it("builds busy, no-answer and cancel codes around the number", () => {
    const c = forwardingCodes("5125550142");
    expect(c.busy).toBe("**67*5125550142#");
    expect(c.noAnswer).toBe("**61*5125550142#");
    expect(c.cancelBusy).toBe("##67#");
    expect(c.cancelNoAnswer).toBe("##61#");
  });
});

describe("registry", () => {
  it("has a Call forwarding section for owners and managers", () => {
    const s = SETTINGS_SECTIONS.find((x) => x.id === "forwarding");
    expect(s?.href).toBe("/settings/forwarding");
    expect(s?.label).toBe("Call forwarding");
    expect(s?.roles).toEqual(["owner", "manager"]);
  });
});
