/**
 * Q156. Staff are offered same-day times whatever the type's notice; the receptionist keeps the notice; the caller's name
 * travels with the visit's notes. The slot maths is real; the database reads and writes are stand-ins. Synthetic data only.
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeSlots, type SlotInput } from "@/modules/scheduling/slots";

const TENANT = "11111111-1111-4111-8111-111111111111";
const STAFF = "22222222-2222-4222-8222-222222222222";
const TYPE = "33333333-3333-4333-8333-333333333333";
// Wednesday 10:00 UTC, open 09:00 to 17:00, notice 24 hours.
const NOW = "2026-12-09T10:00:00.000Z";
const TODAY_2PM = "2026-12-09T14:00:00.000Z";

type Query = { from: string; to: string; applyLeadTime: boolean; now?: Date };
const slotInput = (q: Query): SlotInput => ({
  timeZone: "UTC",
  hours: [3, 4, 5].map((weekday) => ({ weekday, opens: "09:00", closes: "17:00" })),
  closedDates: [],
  type: { durationMinutes: 60, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, minLeadMinutes: 1440, horizonDays: 30 },
  staff: [STAFF],
  busy: [],
  now: q.now ?? new Date(),
  from: q.from,
  to: q.to,
  applyLeadTime: q.applyLeadTime,
});

vi.mock("@/modules/scheduling/queries", () => ({
  freeSlots: async (_c: unknown, _r: unknown, _t: string, q: Query) => ({ slots: computeSlots(slotInput(q)), externalUnavailable: false }),
  slotInputFor: async (_d: unknown, _r: unknown, _t: string, q: Query) => slotInput(q),
  loadSetup: async () => ({ types: [{ id: TYPE, name: "Visit", active: true }] }),
  tenantZone: async () => "UTC",
}));
const holds: { notes: string | null; idempotencyKey: string }[] = [];
vi.mock("@/modules/scheduling/book", () => ({
  holdVoiceVisit: async (_d: unknown, input: (typeof holds)[number]) => (holds.push(input), { ok: true, id: "visit-1" }),
  confirmVoiceVisit: async () => ({ ok: true, status: "confirmed" }),
}));
vi.mock("@/modules/tenancy/context", () => ({
  AuthorizationError: class extends Error {},
  requireMembership: async () => ({ active: { tenantId: TENANT, tenant: { timezone: "UTC" } } }),
  requireRole: vi.fn(),
}));
vi.mock("@/modules/customers/actions", () => ({ saveContact: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => ({}) }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({}) }));
vi.mock("@/integrations/google/tokens", () => ({ googleConfigFrom: () => null }));
vi.mock("@/modules/scheduling/resolver", () => ({ googleResolver: () => ({}) }));

const { freeTimes } = await import("@/app/(app)/appointments/actions");
const { bookOffered, offerSlots } = await import("@/modules/scheduling/voice");

/** A query chain whose answer is the offer for `tool_calls`, and no visit yet for `appointments`. */
function service(): SupabaseClient {
  const chain = (result: unknown): unknown =>
    new Proxy({}, { get: (_t, k) => (k === "then" ? (ok: (v: unknown) => unknown) => ok(result) : k === "maybeSingle" ? async () => result : () => chain(result)) });
  const offer = [{ result: { data: { visit_type_id: TYPE, slots: [{ start: "2026-12-10T14:00:00.000Z" }] } } }];
  return {
    from: (table: string) => chain(table === "tool_calls" ? { data: offer, error: null } : { data: null, error: null }),
    rpc: async () => ({ data: "lead-1", error: null }),
  } as unknown as SupabaseClient;
}
const deps = () => ({ service: service(), read: {} as never, write: {} as never, now: () => new Date(NOW) });
const START = "2026-12-10T14:00:00.000Z";
const book = (callerName: string, notes: string | null) =>
  bookOffered(deps(), { tenantId: TENANT, conversationId: "c1", start: START, callerName, callerE164: "+15550100061", callbackE164: null, siteAddress: null, notes });

beforeEach(() => {
  holds.length = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("same-day times", () => {
  it("staff are offered today's times despite the notice, and none that have passed", async () => {
    const r = await freeTimes({ staffId: STAFF, appointmentTypeId: TYPE, day: "2026-12-09" });
    const slots = r.ok ? r.slots : [];
    expect(slots).toContain(TODAY_2PM);
    expect(slots[0]).toBe("2026-12-09T10:30:00.000Z");
  });

  it("the receptionist still offers nothing inside the notice", async () => {
    const r = await offerSlots(deps(), TENANT, { visitType: null, dateFrom: null, timeFrom: null });
    expect(r.ok && r.starts[0]).toBe("2026-12-10T10:00:00.000Z");
  });
});

describe("the caller's name on a booked visit", () => {
  it("leads the notes, before the caller's own", async () => {
    await book("Alice Example", "Leak under the sink");
    expect(holds[0]!.notes).toBe("Caller: Alice Example\nLeak under the sink");
  });

  it("stands alone without notes, and the longest pair fits the 1,000 character column", async () => {
    await book("Alice Example", null);
    await book("a".repeat(120), "n".repeat(300));
    expect(holds[0]!.notes).toBe("Caller: Alice Example");
    expect(holds[1]!.notes!.length).toBeLessThanOrEqual(1000);
  });

  it("is not part of the hold key: a repeat still matches", async () => {
    await book("Alice", null);
    await book("Alice Example", "again");
    const key = `v1:${createHash("sha256").update([TENANT, "c1", TYPE, START].join("|")).digest("hex")}`;
    expect(holds.map((h) => h.idempotencyKey)).toEqual([key, key]);
  });
});
