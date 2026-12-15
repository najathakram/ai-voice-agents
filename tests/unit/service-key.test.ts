import { describe, expect, it } from "vitest";
import { serviceKeyOf } from "@/modules/pricing/service-key";

describe("serviceKeyOf", () => {
  it.each([
    ["Gutter cleaning", "gutter-cleaning"],
    ["  gutter   cleaning ", "gutter-cleaning"],
    ["gutter-cleaning", "gutter-cleaning"],
    ["Roof & Gutter Repair!", "roof-gutter-repair"],
    ["!!!", ""],
    ["a".repeat(60), "a".repeat(40)],
    [`${"a".repeat(39)} bcd`, "a".repeat(39)], // cut at 40, trailing dash dropped
  ])("%j -> %j", (said, key) => {
    expect(serviceKeyOf(said)).toBe(key);
    expect(serviceKeyOf(key)).toBe(key); // a stored key maps to itself
  });
});
