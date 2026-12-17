/**
 * The calls CSV route (S6 B5) run for real against the local database: a signed-in member's own client, the real
 * calls_export_record RPC, the real route handler. Only who is calling is replaced. Synthetic tenants (L-008).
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
    // The audit write fails: the file must not be sent.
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

const { GET } = await import("@/app/api/exports/calls/route");

const db = serviceClient();
const DAY = 86_400_000;
let a: SyntheticTenant;
let b: SyntheticTenant;
let owner: Caller;
let manager: Caller;
let staff: Caller;
const userIds: string[] = [];

const request = (query = "") => new NextRequest(`http://localhost/api/exports/calls${query}`);
const as = (c: Caller | null) => {
  state.caller = c;
  state.tenantId = a.tenantId;
};
const auditRows = async (tenantId: string) =>
  (await db.from("audit_log").select("metadata, actor_user_id, actor_kind").eq("tenant_id", tenantId).eq("action", "calls.exported").order("id")).data ?? [];

async function makeCall(t: SyntheticTenant, tag: string, over: Record<string, unknown>) {
  const { error } = await db.from("calls").insert({
    tenant_id: t.tenantId,
    agent_id: t.agentId,
    provider_conversation_id: `export-${tag}-${Math.random().toString(36).slice(2, 8)}`,
    status: "completed",
    disposition: "info_only",
    follow_up_status: "none",
    started_at: new Date(Date.now() - DAY).toISOString(),
    ...over,
  });
  if (error) throw error;
}

beforeAll(async () => {
  a = await createTenant(db, "export-a");
  b = await createTenant(db, "export-b");
  const mk = async (role: MemberRole): Promise<Caller> => {
    const s = await createMemberSession(db, a.tenantId, role);
    userIds.push(s.userId);
    return { client: s.client, userId: s.userId, role };
  };
  owner = await mk("owner");
  manager = await mk("manager");
  staff = await mk("staff");
  await makeCall(a, "a1", { caller_e164: "+15550190101", disposition: "lead_captured", summary: "SECRET-SUMMARY-A one" });
  await makeCall(a, "a2", { caller_e164: "+15550190102", disposition: "booked", summary: "SECRET-SUMMARY-A two" });
  await makeCall(a, "a3", { caller_e164: "+15550190103", disposition: "callback_requested", summary: "SECRET-SUMMARY-A three" });
  await makeCall(a, "a-old", { caller_e164: "+15550190104", started_at: new Date(Date.now() - 10 * DAY).toISOString() });
  await makeCall(b, "b1", { caller_e164: "+15550190201", summary: "SECRET-SUMMARY-B one" });
  await makeCall(b, "b2", { caller_e164: "+15550190202", summary: "SECRET-SUMMARY-B two" });
});

afterAll(async () => {
  // The tenants keep their export audit rows (append-only), so they cannot be deleted; the users can.
  await deleteTenant(db, b.tenantId);
  await deleteTenant(db, a.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("GET /api/exports/calls", () => {
  it("[X] export refuses staff and never includes another tenant; it writes one audit row", async () => {
    as(staff);
    const refused = await GET(request());
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("(555)");
    expect(await auditRows(a.tenantId)).toHaveLength(0);

    as(manager);
    const res = await GET(request());
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain("(555) 019-0101");
    expect(csv).toContain("(555) 019-0102");
    expect(csv).toContain("(555) 019-0103");
    expect(csv).not.toContain("(555) 019-0201"); // business B's calls
    expect(csv).not.toContain("(555) 019-0202");
    const rows = await auditRows(a.tenantId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_user_id: manager.userId, actor_kind: "user", metadata: { outcome: "all", count: 4 } });
    expect(await auditRows(b.tenantId)).toHaveLength(0);
  });

  it("sends a CSV with no summary text, never cached, in the business's zone", async () => {
    as(owner);
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="calls-\d{4}-\d{2}-\d{2}\.csv"$/);
    const csv = await res.text();
    expect(csv).not.toContain("SECRET-SUMMARY");
    expect(csv.split("\r\n")[0]).toBe("Call time (America/New_York),Caller,Outcome,Status,Follow-up,Duration (seconds)");
  });

  it("exports the current filter and records that outcome and its count", async () => {
    as(owner);
    const before = (await auditRows(a.tenantId)).length;
    const res = await GET(request("?outcome=booked"));
    const csv = await res.text();
    expect(csv).toContain("(555) 019-0102");
    expect(csv).not.toContain("(555) 019-0101");
    const rows = await auditRows(a.tenantId);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)?.metadata).toEqual({ outcome: "booked", count: 1 });

    const last7 = await (await GET(request("?since=7d"))).text();
    expect(last7).toContain("(555) 019-0101");
    expect(last7).not.toContain("(555) 019-0104"); // ten days old
    expect((await auditRows(a.tenantId)).at(-1)?.metadata).toEqual({ outcome: "all", count: 3, since: "7d" });

    const needs = await (await GET(request("?outcome=needs&since=7d"))).text();
    expect(needs).toContain("(555) 019-0101");
    expect(needs).toContain("(555) 019-0103");
    expect(needs).not.toContain("(555) 019-0102");
    expect((await auditRows(a.tenantId)).at(-1)?.metadata).toEqual({ outcome: "needs", count: 2, since: "7d" });

    // A window other than 7d is ignored, so the old call is back.
    expect(await (await GET(request("?since=30d"))).text()).toContain("(555) 019-0104");
  });

  it("answers 401 with nobody signed in and 400 for a search too short, and writes nothing for either", async () => {
    const before = (await auditRows(a.tenantId)).length;
    as(null);
    expect((await GET(request())).status).toBe(401);
    as(owner);
    expect((await GET(request("?q=ab"))).status).toBe(400);
    expect(await auditRows(a.tenantId)).toHaveLength(before);
  });

  it("sends no file when the audit row cannot be written", async () => {
    as(owner);
    const before = (await auditRows(a.tenantId)).length;
    state.rpcFails = true;
    try {
      const res = await GET(request());
      expect(res.status).toBe(500);
      expect(await res.text()).not.toContain("(555)");
    } finally {
      state.rpcFails = false;
    }
    expect(await auditRows(a.tenantId)).toHaveLength(before);
  });

  it("a member's own session cannot record an export for another business through the RPC", async () => {
    const r = await owner.client.rpc("calls_export_record", { p_tenant_id: b.tenantId, p_outcome: "all", p_count: 1 });
    expect(r.data).toEqual({ error: "not_found" });
    expect(await auditRows(b.tenantId)).toHaveLength(0);
    const asStaff = await staff.client.rpc("calls_export_record", { p_tenant_id: a.tenantId, p_outcome: "all", p_count: 1 });
    expect(asStaff.data).toEqual({ error: "not_found" });
  });
});

describe("export with many linked customers", () => {
  it("still sends the file when 520 calls are linked to 520 different customers (the names are a list-only read)", async () => {
    const c = await createTenant(db, "export-c");
    try {
      const s = await createMemberSession(db, c.tenantId, "owner");
      userIds.push(s.userId);
      const contacts = Array.from({ length: 520 }, (_, i) => ({ tenant_id: c.tenantId, name: `Linked ${i}`, phone_e164: `+1555019${String(3000 + i).padStart(4, "0")}` }));
      const { data: made, error } = await db.from("contacts").insert(contacts).select("id");
      if (error) throw error;
      const calls = made!.map((m, i) => ({
        tenant_id: c.tenantId,
        agent_id: c.agentId,
        provider_conversation_id: `export-many-${i}-${Math.random().toString(36).slice(2, 8)}`,
        status: "completed",
        disposition: "info_only",
        follow_up_status: "none",
        started_at: new Date(Date.now() - DAY).toISOString(),
        caller_e164: `+1555019${String(3000 + i).padStart(4, "0")}`,
        contact_id: m.id,
      }));
      const { error: callsError } = await db.from("calls").insert(calls);
      if (callsError) throw callsError;
      state.caller = { client: s.client, userId: s.userId, role: "owner" };
      state.tenantId = c.tenantId;
      const res = await GET(request());
      expect(res.status).toBe(200);
      expect((await res.text()).split("\r\n").filter(Boolean)).toHaveLength(521);
    } finally {
      await deleteTenant(db, c.tenantId);
    }
  }, 60_000);
});

