import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSetupCalendar, loadSetupData, loadSetupProgress, type SetupReaders } from "@/modules/setup/load";

/** A fake member client: each table answers with its own rows (or error), and every filter is recorded. */
const fake = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]>, failing: null as string | null, filters: [] as [string, string, unknown][], selects: [] as [string, string][] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const where: [string, unknown][] = [];
      const answer = (one: boolean) => {
        if (fake.failing === table) return { data: null, error: { message: "boom" } };
        const rows = (fake.rows[table] ?? []).filter((r) => where.every(([col, v]) => !(col.split(".")[0]! in (r as object)) || [v].flat().includes(col.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], r))));
        return { data: one ? (rows[0] ?? null) : rows, error: null };
      };
      const q = {
        select: (cols: string) => (fake.selects.push([table, cols]), q),
        order: () => q,
        limit: () => q,
        eq: (col: string, v: unknown) => (where.push([col, v]), fake.filters.push([table, col, v]), q),
        in: (col: string, v: unknown) => (where.push([col, v]), q),
        maybeSingle: async () => answer(true),
        then: (done: (v: unknown) => unknown) => Promise.resolve(answer(false)).then(done),
      };
      return q;
    },
  }),
}));
vi.mock("@/modules/scheduling/connect", () => ({ googleConfigured: async () => true }));

const planView = { monthlyCents: 29900, setupCents: 59900, allowanceMinutes: 1000 };

function readers() {
  const client = { marker: "service" };
  const r = {
    full: vi.fn(async () => ({ state: "active", firstPaymentRecorded: true, plan: planView })),
    stateOnly: vi.fn(async () => ({ state: "none", firstPaymentRecorded: false, plan: planView })),
    serviceClient: vi.fn(() => client),
  };
  return { r, client, as: r as unknown as SetupReaders };
}

describe("loadSetupData: which reader each role uses", () => {
  it("owner: the full page reader with their own client, no service client", async () => {
    const { r, as } = readers();
    const data = await loadSetupData("t-1", "owner", as);
    expect(r.full).toHaveBeenCalledWith("t-1");
    expect(r.stateOnly).not.toHaveBeenCalled();
    expect(r.serviceClient).not.toHaveBeenCalled();
    expect(data).toMatchObject({ state: "active", firstPaymentRecorded: true });
  });

  it.each(["manager", "staff"] as const)("%s: only the subscription reader, with the service client and the verified tenant", async (role) => {
    const { r, client, as } = readers();
    const data = await loadSetupData("t-2", role, as);
    expect(r.stateOnly).toHaveBeenCalledWith("t-2", { client });
    expect(r.full).not.toHaveBeenCalled();
    expect(data).toMatchObject({ state: "none", firstPaymentRecorded: false });
  });

  it("a failed read is not swallowed", async () => {
    const { r, as } = readers();
    r.stateOnly.mockRejectedValueOnce(new Error("billing read failed"));
    await expect(loadSetupData("t-3", "manager", as)).rejects.toThrow("billing read failed");
  });
});

describe("loadSetupProgress: one fact at a time", () => {
  beforeEach(() => Object.assign(fake, { rows: {}, failing: null, filters: [] }));
  const none = { hours: false, published: false, number: false };

  it.each([
    ["business_hours", [{ weekday: 1 }], { hours: true }],
    ["phone_numbers", [{ forwarding_did: "+15550170001" }], { number: true }],
    ["agents", [{ published_version: 1 }], { published: true }],
  ])("%s marks its own step and no other", async (table, rows, fact) => {
    fake.rows = { [table]: rows };
    expect(await loadSetupProgress("t-1")).toEqual({ ...none, ...fact });
    expect(fake.filters).toContainEqual([table, "tenant_id", "t-1"]);
  });

  it("an unconnected number and an unpublished agent are not done", async () => {
    fake.rows = { phone_numbers: [{ forwarding_did: null }], agents: [{ published_version: null }] };
    expect(await loadSetupProgress("t-1")).toEqual(none);
  });

  it.each(["business_hours", "phone_numbers", "agents"])("a failed %s read throws", async (table) => {
    fake.failing = table;
    await expect(loadSetupProgress("t-1")).rejects.toThrow("setup progress read failed");
  });
});

describe("loadSetupCalendar: any connected calendar of the business", () => {
  beforeEach(() => Object.assign(fake, { rows: {}, failing: null, filters: [] }));
  const other = { staff_id: "someone-else", status: "connected", account_email: "other@example.test", last_error_code: null };

  it.each([
    ["with no person of their own", []],
    ["with their own person and no connection", [{ id: "s-1", user_id: "u-1" }]],
  ])("a manager %s sees that the business has one, and nobody else's account", async (_, staff) => {
    fake.rows = { staff, calendar_connections: [other] };
    const cal = await loadSetupCalendar("t-1", "u-1");
    expect(cal.anyConnected).toBe(true);
    expect(cal.connection).toBeNull();
    expect(fake.filters).toContainEqual(["calendar_connections", "tenant_id", "t-1"]);
  });

  it("the connection of a person made inactive does not count", async () => {
    fake.selects = [];
    fake.rows = { calendar_connections: [{ ...other, staff: { active: false } }] };
    expect((await loadSetupCalendar("t-1", "u-1")).anyConnected).toBe(false);
    // Without !inner the database would filter only the embedded person and still return the connection.
    expect(fake.selects).toContainEqual(["calendar_connections", "id, staff!inner(active)"]);
    fake.rows = { calendar_connections: [{ ...other, staff: { active: true } }] };
    expect((await loadSetupCalendar("t-1", "u-1")).anyConnected).toBe(true);
  });

  it("an errored connection is not a connected one, and a failed read throws", async () => {
    fake.rows = { calendar_connections: [{ ...other, status: "error" }] };
    expect((await loadSetupCalendar("t-1", "u-1")).anyConnected).toBe(false);
    fake.failing = "calendar_connections";
    await expect(loadSetupCalendar("t-1", "u-1")).rejects.toThrow("setup calendar read failed");
  });
});
