import { describe, expect, it } from "vitest";
import { formatDateTime, formatDuration, formatPhone, normalizePhone, offsetLabel, timeZoneLabel } from "@/lib/format";

describe("format", () => {
  it("renders UTC instants in the tenant time zone, across DST", () => {
    expect(formatDateTime("2026-03-08T06:30:00Z", "America/New_York")).toBe("Mar 8, 1:30 AM");
    expect(formatDateTime("2026-03-08T07:30:00Z", "America/New_York")).toBe("Mar 8, 3:30 AM");
    expect(formatDateTime(null, "America/New_York")).toBe("Time not recorded");
  });
  it("labels time zones for people, falling back to the IANA id", () => {
    expect(timeZoneLabel("America/New_York")).toBe("Eastern Time");
    expect(timeZoneLabel("America/Chicago")).toBe("Central Time");
    expect(timeZoneLabel("Not/AZone")).toBe("Not/AZone");
  });
  it("formats durations", () => {
    expect(formatDuration(125)).toBe("2m 05s");
    expect(formatDuration(42)).toBe("42s");
    expect(formatDuration(null)).toBe("-");
  });
  it("formats phone numbers and withheld caller id", () => {
    expect(formatPhone("+15550100001")).toBe("(555) 010-0001");
    expect(formatPhone("+447700900123")).toBe("+447700900123");
    expect(formatPhone(null, true)).toBe("Caller ID withheld");
    expect(formatPhone(null)).toBe("Unknown number");
  });
  it("labels transcript offsets", () => {
    expect(offsetLabel("2026-12-01T15:01:05Z", "2026-12-01T15:00:00Z")).toBe("1:05");
    expect(offsetLabel(null, "2026-12-01T15:00:00Z")).toBeNull();
  });
});

describe("normalizePhone", () => {
  it.each([
    ["(512) 555-0142", "+15125550142"],
    ["512 555 0142", "+15125550142"],
    ["512.555.0142", "+15125550142"],
    ["1 512 555 0142", "+15125550142"],
    ["+1 512 555 0142", "+15125550142"],
    ["+15125550142", "+15125550142"],
    ["+44 20 7946 0958", "+442079460958"],
  ])("accepts %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });
  it.each([["555-0142"], ["12345"], ["+1 23"], ["0125550142"], ["call me"], ["512 555 CALL"], ["512 555 0142 ext 4"], [""], ["   "]])(
    "rejects %j",
    (input) => {
      expect(normalizePhone(input)).toBeNull();
    },
  );
  it("treats null and undefined as empty", () => {
    expect(normalizePhone(null)).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
  });
});
