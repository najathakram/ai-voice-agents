import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { queryCallsForExport } from "@/modules/calls/queries";

const CONTACT = "11111111-1111-4111-8111-111111111111";
const row = (id: string, contact_id: string | null) => ({
  id, caller_e164: "+15550105101", caller_withheld: false, started_at: null, sort_at: "2026-12-13T10:00:00Z", duration_seconds: 30,
  status: "completed", disposition: "other", follow_up_status: "none", summary: null, has_full_snapshot: true, contact_id,
});

/** A chainable stand-in: every builder call returns itself, and awaiting it yields the table's rows. */
function fake(tables: Record<string, unknown[]>, seen: Array<[string, string, unknown]>) {
  return {
    from(table: string) {
      const chain: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown) => ok({ data: tables[table], error: null }),
      };
      return new Proxy(chain, {
        get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => (seen.push([table, k, a[0]]), proxy())),
      });
      function proxy() {
        return new Proxy(chain, { get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => (seen.push([table, k, a[0]]), proxy())) });
      }
    },
  } as unknown as SupabaseClient;
}

describe("call list carries the linked customer's name (F02)", () => {
  it("names linked calls, leaves others null, and reads contacts for this tenant only", async () => {
    const seen: Array<[string, string, unknown]> = [];
    const db = fake({ calls: [row("a", CONTACT), row("b", null)], contacts: [{ id: CONTACT, name: "Ruth Ramos" }] }, seen);
    const { items } = await queryCallsForExport(db, "tenant-1", {}, 10, 10);
    expect(items.map((i) => i.customerName)).toEqual(["Ruth Ramos", null]);
    expect(seen).toContainEqual(["contacts", "eq", "tenant_id"]);
  });
});
