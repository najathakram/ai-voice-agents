/**
 * Q76: a page left open after switching business in another tab must never write into the other business. `requireRole`
 * takes the business the page was rendered for and refuses any id that is not the open business (stale, missing or forged),
 * and the sent id only narrows: it never picks a business. The real context and RLS run; only the cookie jar is replaced.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const h = vi.hoisted(() => ({ client: null as unknown, jar: new Map<string, string>() }));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined) }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));

const { requireRole } = await import("@/modules/tenancy/context");

const db = serviceClient();
type Member = { client: SupabaseClient; userId: string };
let a: SyntheticTenant;
let b: SyntheticTenant;
let multi: Member; // owner of A and of B
let single: Member; // owner of A only
const userIds: string[] = [];
const ANY = ["owner", "manager", "staff"] as const;

const as = (m: Member, cookie?: string) => {
  h.client = m.client;
  h.jar.clear();
  if (cookie) h.jar.set("active_tenant", cookie);
};
const reason = async (p: Promise<unknown>) => p.then(() => "returned", (e: { reason?: string }) => e.reason ?? "other");

beforeAll(async () => {
  a = await createTenant(db, "stale-a");
  b = await createTenant(db, "stale-b");
  multi = await createMemberSession(db, a.tenantId, "owner");
  single = await createMemberSession(db, a.tenantId, "owner");
  userIds.push(multi.userId, single.userId);
  const extra = await db.from("memberships").insert({ tenant_id: b.tenantId, user_id: multi.userId, role: "owner", active: true });
  if (extra.error) throw extra.error;
});

afterAll(async () => {
  for (const t of [a, b]) await deleteTenant(db, t.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("requireRole with the page's business id", () => {
  it("the open business passes (the action works before any refusal is trusted)", async () => {
    as(multi, b.tenantId);
    expect((await requireRole(ANY, b.tenantId)).active.tenantId).toBe(b.tenantId);
  });

  it("refuses a page stamp that is not the open business", async () => {
    as(multi, b.tenantId);
    expect(await reason(requireRole(ANY, a.tenantId))).toBe("stale_tenant");
  });

  it("refuses a missing stamp: null, empty and undefined", async () => {
    as(multi, a.tenantId);
    for (const stamp of [null, "", undefined]) expect(await reason(requireRole(ANY, stamp))).toBe("stale_tenant");
  });

  it("refuses a forged stamp of a business the user does not belong to, and a forged cookie never widens it", async () => {
    as(multi, a.tenantId);
    expect(await reason(requireRole(ANY, randomUUID()))).toBe("stale_tenant");
    // The cookie names a business the user is not in: the open business falls back to the first by name, and only a stamp of that passes.
    const names = (await db.from("tenants").select("id, name").in("id", [a.tenantId, b.tenantId])).data!;
    const fallback = names.sort((x, y) => x.name.localeCompare(y.name))[0]!.id as string;
    const other = fallback === a.tenantId ? b.tenantId : a.tenantId;
    as(multi, randomUUID());
    expect((await requireRole(ANY, fallback)).active.tenantId).toBe(fallback);
    expect(await reason(requireRole(ANY, other))).toBe("stale_tenant");
  });

  it("a single-business user: the matching stamp passes, a blank one is refused", async () => {
    as(single);
    expect((await requireRole(ANY, a.tenantId)).active.tenantId).toBe(a.tenantId);
    expect(await reason(requireRole(ANY, ""))).toBe("stale_tenant");
  });
});
