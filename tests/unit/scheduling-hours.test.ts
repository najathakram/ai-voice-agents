import { describe, expect, it } from "vitest";
import { HoursSchema, LATEST_CLOSE } from "@/modules/scheduling/hours";

describe("HoursSchema (same rule as the database check)", () => {
  const parse = (opens: string, closes: string) => HoursSchema.safeParse({ hours: [{ weekday: 1, opens, closes }] });

  it("accepts a normal day and normalizes HH:MM to HH:MM:SS", () => {
    const r = parse("09:00", "17:30");
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.hours[0]).toEqual({ weekday: 1, opens: "09:00:00", closes: "17:30:00" });
  });

  it("accepts closing at 23:59", () => {
    expect(parse("00:00", "23:59").success).toBe(true);
    expect(LATEST_CLOSE).toBe("23:59:00");
  });

  it("refuses closing after 23:59", () => {
    expect(parse("09:00", "23:59:30").success).toBe(false);
  });

  it("refuses closing at or before opening (overnight hours are not supported)", () => {
    expect(parse("22:00", "02:00").success).toBe(false);
    expect(parse("09:00", "09:00").success).toBe(false);
  });

  it("refuses a malformed time and a weekday outside 0 to 6", () => {
    expect(parse("9am", "17:00").success).toBe(false);
    expect(parse("24:00", "25:00").success).toBe(false);
    expect(HoursSchema.safeParse({ hours: [{ weekday: 7, opens: "09:00", closes: "17:00" }] }).success).toBe(false);
  });
});
