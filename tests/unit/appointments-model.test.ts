import { describe, expect, it } from "vitest";
import { revokedCounts } from "@/components/appointments/model";
import type { CalendarLeftover } from "@/modules/scheduling/types";

const NOW = new Date("2026-12-07T15:00:00Z");

function left(over: Partial<CalendarLeftover>): CalendarLeftover {
  return { appointmentId: "a", startsAt: "2026-12-08T15:00:00Z", staffId: "s1", staffName: "Bob", accountEmail: null, problem: "no_calendar", seenStartsAt: null, seenEndsAt: null, ...over };
}

describe("revokedCounts", () => {
  it("counts only no_calendar visits that are still ahead, per person", () => {
    const rows = [
      left({ appointmentId: "1" }),
      left({ appointmentId: "2", startsAt: "2026-12-09T15:00:00Z" }),
      left({ appointmentId: "3", startsAt: "2026-12-01T15:00:00Z" }),
      left({ appointmentId: "4", startsAt: "2026-12-07T15:00:00Z" }),
      left({ appointmentId: "5", staffName: "Cara" }),
      left({ appointmentId: "6", problem: "edited_in_google" }),
    ];
    expect(revokedCounts(rows, NOW)).toEqual([
      { staffName: "Bob", count: 2 },
      { staffName: "Cara", count: 1 },
    ]);
  });
  it("is empty when every leftover is in the past", () => {
    expect(revokedCounts([left({ startsAt: "2026-12-01T15:00:00Z" })], NOW)).toEqual([]);
  });
});
