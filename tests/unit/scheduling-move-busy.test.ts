import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { slotInputFor } from "@/modules/scheduling/queries";
import type { CalendarResolver } from "@/modules/scheduling/provider";
import type { SchedulingSetup } from "@/modules/scheduling/types";
import { FakeCalendar } from "../support/fake-calendar";

/** The Move dialog skips the visit being moved; its own Google event is not outside busy time, but other events are. */
const TENANT = "11111111-1111-4111-8111-111111111111";
const STAFF = "22222222-2222-4222-8222-222222222222";
const TYPE = "33333333-3333-4333-8333-333333333333";
const MOVING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const day = (h: number) => `2030-01-15T${String(h).padStart(2, "0")}:00:00.000Z`;

const row = (id: string, h: number) => ({
  id,
  staff_id: STAFF,
  block_start: day(h),
  block_end: day(h + 1),
  starts_at: day(h),
  ends_at: day(h + 1),
  calendar_connection_id: "conn-1",
});

function fakeDb(rows: unknown[]): SupabaseClient {
  const chain = (result: unknown): unknown =>
    new Proxy({}, { get: (_t, k) => (k === "then" ? (resolve: (v: unknown) => unknown) => resolve(result) : k === "maybeSingle" ? async () => result : () => chain(result)) });
  return { from: (table: string) => chain(table === "tenants" ? { data: { timezone: "UTC" }, error: null } : { data: rows, error: null }) } as unknown as SupabaseClient;
}

const setup: SchedulingSetup = {
  staff: [{ id: STAFF, userId: null, name: "Synthetic", roleLabel: null, color: "blue", active: true }],
  types: [{ id: TYPE, name: "Visit", durationMinutes: 60, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, minLeadMinutes: 0, horizonDays: 9999, active: true }],
  staffTypes: {},
  hours: [],
  closedDates: [],
  connections: [],
};

describe("slotInputFor with ignoreAppointmentId", () => {
  it("does not count the moving visit's own Google event as outside busy time; other events and visits still block", async () => {
    const fake = new FakeCalendar();
    const ev = (id: string, h: number) => ({ id, startsAt: day(h), endsAt: day(h + 1), summary: "x", location: null });
    fake.calendars.set("cal-1", new Map([["e1", ev("e1", 10)], ["e2", ev("e2", 13)]]));
    fake.busy.set("cal-1", [{ start: day(15), end: day(16) }]); // a person's own entry
    const resolve = { forStaff: async () => ({ kind: "ready", handle: { connectionId: "conn-1", calendarId: "cal-1", provider: fake } }) } as unknown as CalendarResolver;
    const db = fakeDb([row(MOVING, 10), row(OTHER, 13)]);
    const q = { appointmentTypeId: TYPE, from: day(0), to: day(23), applyLeadTime: false, ignoreAppointmentId: MOVING };

    const input = await slotInputFor(db, resolve, TENANT, q, setup);
    expect(input.busy.map((b) => [b.source, b.start.slice(11, 13)])).toEqual([
      ["visit", "13"],
      ["external", "15"],
    ]);
    const all = await slotInputFor(db, resolve, TENANT, { ...q, ignoreAppointmentId: undefined }, setup);
    expect(all.busy.filter((b) => b.source === "visit")).toHaveLength(2);
  });
});
