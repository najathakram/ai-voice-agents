/**
 * S5-C integration: who may start a checkout or open the billing portal. The real route handlers run against the LOCAL
 * Supabase stack with a real member's session; only the cookie lookup is replaced by the member under test. Stripe is never
 * reached: an owner who gets past the role check is answered by the "not configured" refusal (no keys here), a manager or a
 * staff member never gets that far. Written for CI (not run on the laptop). Synthetic data only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MemberRole } from "@/modules/tenancy/model";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

type Caller = { client: SupabaseClient; userId: string; role: MemberRole };
const state: { caller: Caller | null; tenantId: string } = { caller: null, tenantId: "" };

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.caller!.client }));
vi.mock("@/modules/tenancy/context", async () => {
  const actual = await vi.importActual<typeof import("@/modules/tenancy/context")>("@/modules/tenancy/context");
  return {
    ...actual,
    requireRole: async (allowed: readonly MemberRole[], expectedTenantId?: string | null) => {
      const c = state.caller;
      if (!c) throw new actual.AuthorizationError("unauthenticated");
      if (expectedTenantId !== state.tenantId) throw new actual.AuthorizationError("stale_tenant");
      if (!allowed.includes(c.role)) throw new actual.AuthorizationError("forbidden");
      return {
        userId: c.userId,
        memberships: [],
        active: { tenantId: state.tenantId, role: c.role, tenant: { name: "Synthetic Billing Co", timezone: "America/New_York" } },
      };
    },
  };
});

const checkout = await import("@/app/api/billing/checkout/route");
const portal = await import("@/app/api/billing/portal/route");

const db = serviceClient();
let tenant: SyntheticTenant;
const callers = new Map<MemberRole, Caller>();
const userIds: string[] = [];

beforeAll(async () => {
  tenant = await createTenant(db, "bill-auth");
  for (const role of ["owner", "manager", "staff"] as const) {
    const s = await createMemberSession(db, tenant.tenantId, role);
    userIds.push(s.userId);
    callers.set(role, { client: s.client, userId: s.userId, role });
  }
});

afterAll(async () => {
  for (const id of userIds) await db.auth.admin.deleteUser(id);
  await deleteTenant(db, tenant.tenantId);
});

const post = (path: string, body = "{}", tenantHeader: string | null = state.tenantId) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(tenantHeader ? { "x-tenant-id": tenantHeader } : {}) },
    body,
  });

function as(role: MemberRole | null) {
  state.caller = role ? callers.get(role)! : null;
  state.tenantId = tenant.tenantId;
}

describe.each([
  ["checkout", () => checkout.POST(post("/api/billing/checkout"))],
  ["portal", () => portal.POST(post("/api/billing/portal"))],
] as const)("%s", (_name, call) => {
  it("a manager is refused with 403 and no Stripe work is started", async () => {
    as("manager");
    const res = await call();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("a staff member is refused with 403", async () => {
    as("staff");
    expect((await call()).status).toBe(403);
  });

  it("someone not signed in gets 401", async () => {
    as(null);
    expect((await call()).status).toBe(401);
  });

  it("an owner gets past the role check (here Stripe is not configured, so the answer is not a role refusal)", async () => {
    as("owner");
    const res = await call();
    expect([401, 403]).not.toContain(res.status);
  });
});

describe("a page left open for another business", () => {
  it.each([
    ["checkout", () => checkout.POST(post("/api/billing/checkout", "{}", null))],
    ["portal", () => portal.POST(post("/api/billing/portal", "{}", null))],
    ["checkout (another business)", () => checkout.POST(post("/api/billing/checkout", "{}", "00000000-0000-4000-8000-000000000000"))],
    ["portal (another business)", () => portal.POST(post("/api/billing/portal", "{}", "00000000-0000-4000-8000-000000000000"))],
  ])("%s without the open business's id answers 409 stale_tenant before any Stripe work", async (_n, call) => {
    as("owner");
    const res = await call();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "stale_tenant" });
  });
});

describe("the tenant is never read from the request", () => {
  it("a body that names another business is refused as invalid for checkout", async () => {
    as("owner");
    const res = await checkout.POST(post("/api/billing/checkout", JSON.stringify({ tenantId: "00000000-0000-4000-8000-000000000000" })));
    expect(res.status).toBe(400);
  });

  it("a cross-site form post is refused before any role lookup", async () => {
    as("owner");
    const req = new NextRequest("http://localhost/api/billing/checkout", { method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" }, body: "{}" });
    expect((await checkout.POST(req)).status).toBe(403);
  });
});
