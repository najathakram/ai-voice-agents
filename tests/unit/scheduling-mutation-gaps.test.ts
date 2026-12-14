import { describe, expect, it } from "vitest";
import { HoursSchema } from "@/modules/scheduling/hours";
import { settingsResult } from "@/modules/scheduling/result";
import { isOpenItem, OPEN_ITEM_STATUSES, statusLabel } from "@/modules/scheduling/status";
import { computeSlots, explainConflict, hoursProblems, type SlotInput } from "@/modules/scheduling/slots";

// Gaps a mutation run (pnpm mutate:scheduling, P12 pilot) found: each test fails against the named mutant.

describe("hours: the time pattern is anchored at both ends", () => {
  const ok = (opens: string, closes: string) => HoursSchema.safeParse({ hours: [{ weekday: 1, opens, closes }] }).success;
  it("refuses text before or after a valid time", () => {
    expect(ok("09:00pm", "17:00")).toBe(false);
    expect(ok("x09:00", "17:00")).toBe(false);
    expect(ok("09:00", "17:00:7")).toBe(false);
    expect(ok("09:00", "17:00:61")).toBe(false);
  });
});

describe("slots: weekday bounds and back-to-back visits", () => {
  const row = (weekday: number) => [{ weekday, opens: "08:00", closes: "17:00" }];
  it("Saturday (6) is a valid weekday, 7, -1 and 1.5 are not", () => {
    expect(hoursProblems(row(6))).toEqual([]);
    for (const w of [7, -1, 1.5]) expect(hoursProblems(row(w)).map((p) => p.reason)).toEqual(["bad_weekday"]);
  });

  const base: Omit<SlotInput, "from" | "to"> = {
    timeZone: "America/New_York",
    hours: [{ weekday: 4, opens: "08:00", closes: "17:00" }],
    closedDates: [],
    type: { durationMinutes: 60, bufferBeforeMinutes: 15, bufferAfterMinutes: 15, minLeadMinutes: 0, horizonDays: 60 },
    staff: ["a"],
    // Thursday 2026-12-10, 10:00 to 11:15 local: ends exactly where a 11:30 visit's buffer starts.
    busy: [{ staffId: "a", start: "2026-12-10T15:00:00Z", end: "2026-12-10T16:15:00Z", source: "visit" }],
    now: "2026-12-09T14:00:00Z",
    applyLeadTime: false,
  };
  it("a visit that starts the moment another ends is offered and is not a conflict", () => {
    const slots = computeSlots({ ...base, from: "2026-12-10T00:00:00Z", to: "2026-12-11T00:00:00Z" }).a!;
    expect(slots).toContain("2026-12-10T16:30:00.000Z"); // 11:30 local
    expect(explainConflict(base, { staffId: "a", start: "2026-12-10T16:30:00.000Z" }).conflicts).toEqual([]);
  });
  it("a visit that ends the moment busy time starts is offered and is not a conflict", () => {
    const flush = { ...base, type: { ...base.type, bufferBeforeMinutes: 0, bufferAfterMinutes: 0 } };
    const slots = computeSlots({ ...flush, from: "2026-12-10T00:00:00Z", to: "2026-12-11T00:00:00Z" }).a!;
    expect(slots).toContain("2026-12-10T14:00:00.000Z"); // 09:00 local, ends 10:00 as busy starts
    expect(explainConflict(flush, { staffId: "a", start: "2026-12-10T14:00:00.000Z" }).conflicts).toEqual([]);
  });
});

describe("status: a booked visit whose calendar is catching up", () => {
  it("reads Not confirmed yet and is an open item; once synced it is Booked and closed", () => {
    expect(statusLabel("confirmed", true)).toBe("Not confirmed yet");
    expect(statusLabel("confirmed", false)).toBe("Booked");
    expect(isOpenItem("confirmed", true)).toBe(true);
    expect(isOpenItem("confirmed", false)).toBe(false);
    expect(isOpenItem("completed", true)).toBe(false);
    expect(statusLabel("cancelled", false)).toBe("Cancelled");
  });
  it("the open-items list names exactly the five statuses", () => {
    expect([...OPEN_ITEM_STATUSES]).toEqual(["held", "pending_external", "reconciliation_required", "failed", "expired"]);
  });
});

describe("settingsResult maps a settings function answer to a code, never a raw error", () => {
  it("database errors: 42501 forbidden, 22023 invalid, anything else failed", () => {
    expect(settingsResult({ data: null, error: { code: "42501" } })).toEqual({ ok: false, code: "forbidden" });
    expect(settingsResult({ data: null, error: { code: "22023" } })).toEqual({ ok: false, code: "invalid" });
    expect(settingsResult({ data: null, error: { code: "XX000" } })).toEqual({ ok: false, code: "failed" });
  });
  it("a missing or non-object body fails; a body error is passed on only when it is a known code", () => {
    expect(settingsResult({ data: null, error: null })).toEqual({ ok: false, code: "failed" });
    expect(settingsResult({ data: "x", error: null })).toEqual({ ok: false, code: "failed" });
    expect(settingsResult({ data: { error: "forbidden" }, error: null })).toEqual({ ok: false, code: "forbidden" });
    expect(settingsResult({ data: { error: "made up" }, error: null })).toEqual({ ok: false, code: "failed" });
  });
  it("success carries the body through", () => {
    expect(settingsResult({ data: { id: "1" }, error: null })).toEqual({ ok: true, data: { id: "1" } });
  });
});
