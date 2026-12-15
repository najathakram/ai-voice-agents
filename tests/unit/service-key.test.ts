import { describe, expect, it } from "vitest";
import { nameKey, serviceKeyOf, uniqueServiceKey } from "@/modules/pricing/service-key";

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

describe("nameKey", () => {
  it("is the same for spellings that differ only in case, spaces and marks, in any script", () => {
    expect(nameKey("Gutter cleaning")).toBe(nameKey("  gutter-CLEANING! "));
    expect(nameKey("屋根 修理")).toBe(nameKey("屋根修理"));
    expect(nameKey("Café")).toBe(nameKey("CAFÉ"));
  });
  it("keeps the whole name (no cut) and tells different names apart", () => {
    const a = `${"x".repeat(60)} front`;
    expect(nameKey(a)).not.toBe(nameKey(`${"x".repeat(60)} back`));
    expect(nameKey("Roof repair")).not.toBe(nameKey("Roof repairs"));
  });
});

describe("uniqueServiceKey", () => {
  const rows = (...r: [string, string][]) => r.map(([service_key, label]) => ({ service_key, label }));
  it("is the slug when nothing else uses it, or only the same service does", () => {
    expect(uniqueServiceKey("Gutter cleaning", [])).toBe("gutter-cleaning");
    expect(uniqueServiceKey("Gutter cleaning", rows(["gutter-cleaning", "gutter cleaning"]))).toBe("gutter-cleaning");
  });
  it("gives two names equal in their first 40 characters two keys", () => {
    const front = "Standard residential exterior window cleaning, front";
    const back = "Standard residential exterior window cleaning, back";
    const first = uniqueServiceKey(front, []);
    const second = uniqueServiceKey(back, rows([first, front]));
    expect(second).not.toBe(first);
    expect(second).toMatch(/^[a-z0-9-]{1,40}$/);
    expect(uniqueServiceKey(back, rows([first, front], [second, back]))).toBe(second);
  });
  it("gives names with no Latin letters their own keys", () => {
    const first = uniqueServiceKey("屋根修理", []);
    expect(first).toBe("service");
    expect(uniqueServiceKey("雨どい掃除", rows([first, "屋根修理"]))).toBe("service-2");
  });
});
