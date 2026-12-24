import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { queryToday } from "@/modules/calls/queries";

// Q96 F01: Today's cards are headed by the linked customer's name. One tenant-scoped contacts read for the page's (at most 50) ids (L-074).
const cid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, contact_id: string | null) => ({
  id: cid(1000 + n), caller_e164: `+155501${String(n).padStart(5, "0")}`, caller_withheld: false, started_at: null, sort_at: "2026-12-13T10:00:00Z",
  duration_seconds: 30, status: "completed", disposition: "callback_requested", follow_up_status: "none", summary: null, has_full_snapshot: true, contact_id,
});

type Call = [table: string, method: string, args: unknown[]];
function fake(tables: Record<string, unknown[]>, seen: Call[]) {
  const make = (table: string): unknown =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, k: string) => {
        if (k === "then") return (ok: (v: unknown) => unknown) => ok({ data: tables[table], error: null, count: (tables[table] ?? []).length });
        return (...args: unknown[]) => (seen.push([table, k, args]), make(table));
      },
    });
  return { from: (table: string) => make(table) } as unknown as SupabaseClient;
}

describe("queryToday names the linked customers", () => {
  it("names linked calls, leaves unlinked ones null, and reads contacts for this tenant only", async () => {
    const seen: Call[] = [];
    const db = fake({ calls: [row(1, cid(1)), row(2, null)], contacts: [{ id: cid(1), name: "Ruth Ramos" }] }, seen);
    const { items } = await queryToday(db, "tenant-1", { tab: "needs" });
    expect(items.map((i) => i.customerName)).toEqual(["Ruth Ramos", null]);
    expect(seen).toContainEqual(["contacts", "eq", ["tenant_id", "tenant-1"]]);
  });

  it("the largest page (51 rows read, 50 shown, all linked) makes one contacts read of 50 ids, well under the in() limit", async () => {
    const seen: Call[] = [];
    const rows = Array.from({ length: 51 }, (_, n) => row(n + 1, cid(n + 1)));
    const db = fake({ calls: rows, contacts: rows.map((r) => ({ id: r.contact_id, name: `Name ${r.contact_id}` })) }, seen);
    const { items, truncated } = await queryToday(db, "tenant-1", { tab: "all" });
    expect(items).toHaveLength(50);
    expect(truncated).toBe(true);
    const reads = seen.filter(([t, m]) => t === "contacts" && m === "in");
    expect(reads).toHaveLength(1);
    expect((reads[0]![2][1] as string[]).length).toBe(50);
    expect(items.every((i) => i.customerName !== null)).toBe(true);
  });

  it("a failed names read still shows Today, with the numbers", async () => {
    const seen: Call[] = [];
    const db = fake({ calls: [row(1, cid(1))], contacts: [] }, seen);
    const real = db.from.bind(db);
    (db as unknown as { from: (t: string) => unknown }).from = (table: string) =>
      table === "contacts" ? { select: () => ({ eq: () => ({ in: () => Promise.resolve({ data: null, error: { message: "boom" } }) }) }) } : real(table);
    const { items } = await queryToday(db, "tenant-1", { tab: "needs" });
    expect(items).toHaveLength(1);
    expect(items[0]!.customerName).toBeNull();
  });

  it("Q88: a refused call is marked, so no screen promises a summary for it", async () => {
    const seen: Call[] = [];
    const rows = [{ ...row(1, null), consent_state: "refused" }, { ...row(2, null), consent_state: "unknown" }];
    const { items } = await queryToday(fake({ calls: rows, contacts: [] }, seen), "tenant-1", { tab: "all" });
    expect(items.map((i) => i.refused)).toEqual([true, false]);
    expect(seen.find(([t, m]) => t === "calls" && m === "select")![2][0]).toContain("consent_state");
  });

  it("no linked call means no contacts read at all", async () => {
    const seen: Call[] = [];
    await queryToday(fake({ calls: [row(1, null)], contacts: [] }, seen), "tenant-1", { tab: "needs" });
    expect(seen.some(([t]) => t === "contacts")).toBe(false);
  });
});
