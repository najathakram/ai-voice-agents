/**
 * The customers CSV route (P56) run for real against the local database: a signed-in member's own client, the real
 * customers_export_record RPC, the real route handler. Only who is calling is replaced. Synthetic tenants (L-008).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MemberRole } from "@/modules/tenancy/model";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

type Caller = { client: SupabaseClient; userId: string; role: MemberRole };
const state: { caller: Caller | null; tenantId: string; rpcFails: boolean } = { caller: null, tenantId: "", rpcFails: false };

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const real = state.caller!.client;
    if (!state.rpcFails) return real;
    return new Proxy(real, {
      get(target, key) {
        if (key === "rpc") return async () => ({ data: null, error: { message: "synthetic failure" } });
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  },
}));
vi.mock("@/modules/tenancy/context", async () => {
  const actual = await vi.importActual<typeof import("@/modules/tenancy/context")>("@/modules/tenancy/context");
  return {
    ...actual,
    requireRoleNoPageCheck: async (allowed: readonly MemberRole[]) => {
      const c = state.caller;
      if (!c) throw new actual.AuthorizationError("unauthenticated");
      if (!allowed.includes(c.role)) throw new actual.AuthorizationError("forbidden");
      return { userId: c.userId, memberships: [], active: { tenantId: state.tenantId, role: c.role, tenant: { timezone: "America/New_York" } } };
    },
  };
});

const { GET } = await import("@/app/api/exports/customers/route");

const db = serviceClient();
let a: SyntheticTenant;
let b: SyntheticTenant;
let owner: Caller;
let manager: Caller;
let staff: Caller;
const userIds: string[] = [];

const request = (query = "") => new NextRequest(`http://localhost/api/exports/customers${query}`);
const as = (c: Caller | null) => {
  state.caller = c;
  state.tenantId = a.tenantId;
};
const auditRows = async (tenantId: string) =>
  (await db.from("audit_log").select("metadata, actor_user_id, actor_kind").eq("tenant_id", tenantId).eq("action", "customers.exported").order("id")).data ?? [];

beforeAll(async () => {
  a = await createTenant(db, "cexport-a");
  b = await createTenant(db, "cexport-b");
  const mk = async (role: MemberRole): Promise<Caller> => {
    const s = await createMemberSession(db, a.tenantId, role);
    userIds.push(s.userId);
    return { client: s.client, userId: s.userId, role };
  };
  owner = await mk("owner");
  manager = await mk("manager");
  staff = await mk("staff");
  const mkContact = async (t: SyntheticTenant, row: Record<string, unknown>) => {
    const { data, error } = await db.from("contacts").insert({ tenant_id: t.tenantId, ...row }).select("id").single();
    if (error) throw error;
    return data.id as string;
  };
  const sam = await mkContact(a, { name: "Sam Synthetic", phone_e164: "+15550190101", email: "sam@example.test", address: "12 Elm Street" });
  await mkContact(a, { name: "=HYPERLINK(\"http://x.test\")", phone_e164: "+15550190102" });
  await mkContact(b, { name: "Other Tenant Person", phone_e164: "+15550190201" });
  const { error } = await db.from("leads").insert({ tenant_id: a.tenantId, contact_id: sam, stage: "quoted", scope: "SECRET-SCOPE", next_step: "Send quote", next_step_due: "2026-12-20" });
  if (error) throw error;
});

afterAll(async () => {
  // The tenants keep their export audit rows (append-only), so they cannot be deleted; the users can.
  await deleteTenant(db, b.tenantId);
  await deleteTenant(db, a.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("GET /api/exports/customers", () => {
  it("[X] refuses staff, never includes another tenant, and writes one audit row", async () => {
    as(staff);
    const refused = await GET(request("?filter=all"));
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("(555)");
    expect(await auditRows(a.tenantId)).toHaveLength(0);

    as(manager);
    const res = await GET(request("?filter=all"));
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain("Sam Synthetic");
    expect(csv).toContain("(555) 019-0102");
    expect(csv).not.toContain("Other Tenant Person");
    expect(csv).not.toContain("(555) 019-0201");
    const rows = await auditRows(a.tenantId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_user_id: manager.userId, actor_kind: "user", metadata: { view: "all", count: 2 } });
    expect(await auditRows(b.tenantId)).toHaveLength(0);
  });

  it("sends only the screen's fields, guards formulas, and is never cached", async () => {
    as(owner);
    const res = await GET(request("?filter=all"));
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="customers-\d{4}-\d{2}-\d{2}\.csv"$/);
    const csv = await res.text();
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("Name,Phone,Email,Address,Last activity (America/New_York),Job stage,Next step,Next step due");
    expect(csv).not.toContain("SECRET-SCOPE");
    expect(csv).toContain("Sam Synthetic,(555) 019-0101,sam@example.test,12 Elm Street");
    expect(csv).toContain("Quoted,Send quote,2026-12-20");
    expect(csv).toContain("'=HYPERLINK"); // a cell that starts with = gets a leading quote
  });

  it("follows the search and records only the view and the count, not the words", async () => {
    as(owner);
    const res = await GET(request("?q=Sam"));
    const csv = await res.text();
    expect(csv).toContain("Sam Synthetic");
    expect(csv).not.toContain("019-0102");
    const last = (await auditRows(a.tenantId)).at(-1);
    expect(last?.metadata).toEqual({ view: "search", count: 1 });
  });

  it("answers 401 with nobody signed in, and sends no file when the audit row cannot be written", async () => {
    as(null);
    expect((await GET(request())).status).toBe(401);
    as(owner);
    const before = (await auditRows(a.tenantId)).length;
    state.rpcFails = true;
    try {
      const res = await GET(request("?filter=all"));
      expect(res.status).toBe(500);
      expect(await res.text()).not.toContain("Sam");
    } finally {
      state.rpcFails = false;
    }
    expect(await auditRows(a.tenantId)).toHaveLength(before);
  });

  it("a member's own session cannot record an export for another business through the RPC", async () => {
    const r = await owner.client.rpc("customers_export_record", { p_tenant_id: b.tenantId, p_view: "all", p_count: 1 });
    expect(r.data).toEqual({ error: "not_found" });
    expect(await auditRows(b.tenantId)).toHaveLength(0);
    const asStaff = await staff.client.rpc("customers_export_record", { p_tenant_id: a.tenantId, p_view: "all", p_count: 1 });
    expect(asStaff.data).toEqual({ error: "not_found" });
    const bad = await owner.client.rpc("customers_export_record", { p_tenant_id: a.tenantId, p_view: "everything", p_count: 1 });
    expect(bad.data).toEqual({ error: "invalid" });
  });
});

describe("a long export (Q55)", () => {
  it("[X] holds all 1,001 customers once each, in one file, with the true count in the audit row and no truncation flag", async () => {
    // The API answers at most 1,000 rows a request: a single 5,001-row read stopped there without saying so.
    const c = await createTenant(db, "cexport-c");
    const bulk = await createMemberSession(db, c.tenantId, "owner");
    userIds.push(bulk.userId);
    const N = 1001;
    const same = "2026-12-01T10:00:00.000Z"; // most share one time, so only the id can keep the pages apart
    const rows = Array.from({ length: N }, (_, i) => ({
      tenant_id: c.tenantId,
      name: `Bulk ${String(i).padStart(4, "0")}`,
      phone_e164: `+1555019${String(5000 + i).padStart(4, "0")}`,
      last_activity_at: i % 50 === 0 ? `2026-12-0${(i / 50) % 9 + 1}T09:00:00.000Z` : same,
    }));
    for (let i = 0; i < rows.length; i += 250) {
      const { error } = await db.from("contacts").insert(rows.slice(i, i + 250));
      if (error) throw error;
    }
    try {
      state.caller = { client: bulk.client, userId: bulk.userId, role: "owner" };
      state.tenantId = c.tenantId;
      const res = await GET(request("?filter=all"));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-export-truncated")).toBeNull();
      const lines = (await res.text()).split("\r\n").filter((l) => l !== "");
      const names = lines.slice(1).map((l) => l.split(",")[0] ?? "");
      expect(names).toHaveLength(N);
      expect(new Set(names).size).toBe(N);
      expect(names.every((n) => /^Bulk \d{4}$/.test(n))).toBe(true);
      const audit = (await auditRows(c.tenantId)).at(-1);
      expect(audit?.metadata).toEqual({ view: "all", count: N });
    } finally {
      await db.from("contacts").delete().eq("tenant_id", c.tenantId);
      await deleteTenant(db, c.tenantId);
    }
  }, 120_000);
});
