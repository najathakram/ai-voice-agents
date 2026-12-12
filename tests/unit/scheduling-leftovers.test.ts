import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { listCalendarLeftovers } from "@/modules/scheduling/queries";

/** Past no_calendar rows are shown nowhere and would pile up behind the 500-row limit, so the read leaves them out. */
describe("listCalendarLeftovers", () => {
  it("asks for no_calendar only for visits that have not started, and for the other problems always", async () => {
    const calls: Array<[string, unknown[]]> = [];
    const chain: unknown = new Proxy({}, { get: (_t, k) => (k === "then" ? (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null }) : (...args: unknown[]) => (calls.push([String(k), args]), chain)) });
    const db = { from: () => chain } as unknown as SupabaseClient;

    const before = Date.now();
    await listCalendarLeftovers(db, "11111111-1111-4111-8111-111111111111");

    const filter = String(calls.find(([name]) => name === "or")?.[1][0]);
    expect(filter).toMatch(/^sync_problem\.in\.\(edited_in_google,removed_in_google,duplicate,refused,stale\),and\(sync_problem\.eq\.no_calendar,starts_at\.gt\.(.+)\)$/);
    const bound = Date.parse(filter.match(/starts_at\.gt\.(.+)\)$/)![1]!);
    expect(bound).toBeGreaterThanOrEqual(before);
    expect(bound).toBeLessThanOrEqual(Date.now());
    expect(calls.some(([name, args]) => name === "in" && JSON.stringify(args).includes("no_calendar"))).toBe(false);
  });
});
