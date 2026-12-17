/**
 * S6 B1: business settings and the tenant switcher, through the real server actions and the real tenancy context
 * (memberships are read through the signed-in member's own client; only the cookie jar and the cache refresh are
 * replaced). Synthetic tenants; only this file's own rows are asserted on (L-008).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const h = vi.hoisted(() => ({
  client: null as unknown,
  jar: new Map<string, { value: string; options: Record<string, unknown> }>(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)!.value } : undefined),
    getAll: () => [...h.jar.entries()].map(([name, c]) => ({ name, value: c.value })),
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      h.jar.set(name, { value, options });
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));

const { saveBusinessSettings } = await import("@/modules/settings/actions");
const { switchTenant } = await import("@/modules/tenancy/actions");
const { requireRoleNoPageCheck } = await import("@/modules/tenancy/context");

const db = serviceClient();
type Member = { client: SupabaseClient; userId: string };
let a: SyntheticTenant;
let b: SyntheticTenant;
let c: SyntheticTenant; // the multi-membership user has an inactive membership here
let s: SyntheticTenant; // suspended
let owner: Member;
let manager: Member;
let staff: Member;
let outsider: Member; // owner of B only
let multi: Member; // owner in A, staff in B, removed from C, member of suspended S
const userIds: string[] = [];

const as = (m: Member, activeTenant?: string) => {
  h.client = m.client;
  h.jar.clear();
  if (activeTenant) h.jar.set("active_tenant", { value: activeTenant, options: {} });
};
const row = async (tenantId: string) =>
  (await db.from("tenants").select("name, timezone, voicemail_number, updated_at").eq("id", tenantId).single()).data!;
const auditRows = async (tenantId: string) =>
  (await db.from("audit_log").select("action, actor_kind, metadata").eq("tenant_id", tenantId).eq("action", "tenant.settings_saved")).data ?? [];
const same = (x: string, y: string) => new Date(x).getTime() === new Date(y).getTime();

beforeAll(async () => {
  a = await createTenant(db, "set-a");
  b = await createTenant(db, "set-b");
  c = await createTenant(db, "set-c");
  s = await createTenant(db, "set-s");
  await db.from("tenants").update({ status: "suspended" }).eq("id", s.tenantId);
  const mk = async (t: SyntheticTenant, role: "owner" | "manager" | "staff"): Promise<Member> => {
    const m = await createMemberSession(db, t.tenantId, role);
    userIds.push(m.userId);
    return m;
  };
  owner = await mk(a, "owner");
  manager = await mk(a, "manager");
  staff = await mk(a, "staff");
  outsider = await mk(b, "owner");
  multi = await mk(a, "owner");
  const extra = await db.from("memberships").insert([
    { tenant_id: b.tenantId, user_id: multi.userId, role: "staff", active: true },
    { tenant_id: c.tenantId, user_id: multi.userId, role: "owner", active: false },
    { tenant_id: s.tenantId, user_id: multi.userId, role: "owner", active: true },
  ]);
  if (extra.error) throw extra.error;
});

afterAll(async () => {
  // Tenants with audit rows cannot be deleted (append-only audit_log); the unique names keep reruns apart.
  for (const t of [a, b, c, s]) await deleteTenant(db, t.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("tenant_settings_save through the action", () => {
  it("an owner saves the name, time zone and voicemail number, with one audit row of field names", async () => {
    as(owner);
    const before = await row(a.tenantId);
    const r = await saveBusinessSettings({ tenantId: a.tenantId,
      name: "  Alpha Roofing One (synthetic)  ",
      timezone: "America/Chicago",
      voicemailNumber: "(555) 010-0123",
      expectedUpdatedAt: before.updated_at,
    });
    expect(r.ok).toBe(true);
    const after = await row(a.tenantId);
    expect(after).toMatchObject({ name: "Alpha Roofing One (synthetic)", timezone: "America/Chicago", voicemail_number: "+15550100123" });
    if (r.ok) {
      expect(r.changed.sort()).toEqual(["name", "timezone", "voicemail_number"]);
      expect(same(r.updatedAt, after.updated_at)).toBe(true);
      expect(r.previous.voicemailNumber).toBeNull();
    }
    expect(new Date(after.updated_at).getTime()).toBeGreaterThan(new Date(before.updated_at).getTime());
    const audit = await auditRows(a.tenantId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_kind: "user", metadata: { changed: ["name", "timezone", "voicemail_number"] } });
    expect(JSON.stringify(audit[0]!.metadata)).not.toContain("Roofing");
  });

  it("a stale version is refused and the row keeps the newer save; the version a save returned is accepted", async () => {
    as(owner);
    const v1 = (await row(a.tenantId)).updated_at;
    const first = await saveBusinessSettings({ tenantId: a.tenantId, name: "Alpha Two (synthetic)", timezone: "America/Chicago", voicemailNumber: "(555) 010-0123", expectedUpdatedAt: v1 });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = await saveBusinessSettings({ tenantId: a.tenantId, name: "Alpha Three (synthetic)", timezone: "America/Chicago", voicemailNumber: "(555) 010-0123", expectedUpdatedAt: first.updatedAt });
    expect(second.ok).toBe(true);
    const old = await saveBusinessSettings({ tenantId: a.tenantId, name: "Alpha Stale (synthetic)", timezone: "America/Chicago", voicemailNumber: "(555) 010-0123", expectedUpdatedAt: v1 });
    expect(old).toEqual({ ok: false, code: "stale" });
    expect((await row(a.tenantId)).name).toBe("Alpha Three (synthetic)");
  });

  it("Undo is the same save with the previous values and the newest version", async () => {
    as(owner);
    const start = await row(a.tenantId);
    const saved = await saveBusinessSettings({ tenantId: a.tenantId, name: "Alpha Undo Me (synthetic)", timezone: "America/Denver", voicemailNumber: "", expectedUpdatedAt: start.updated_at });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const undone = await saveBusinessSettings({ tenantId: a.tenantId,
      name: saved.previous.name,
      timezone: saved.previous.timezone,
      voicemailNumber: saved.previous.voicemailNumber ?? "",
      expectedUpdatedAt: saved.updatedAt,
    });
    expect(undone.ok).toBe(true);
    const now = await row(a.tenantId);
    expect(now).toMatchObject({ name: start.name, timezone: start.timezone, voicemail_number: start.voicemail_number });
  });

  it("a number that is not a phone number is refused before the database is asked, and the row is untouched", async () => {
    as(owner);
    const before = await row(a.tenantId);
    const r = await saveBusinessSettings({ tenantId: a.tenantId, name: before.name, timezone: before.timezone, voicemailNumber: "call me", expectedUpdatedAt: before.updated_at });
    expect(r).toEqual({ ok: false, code: "invalid", field: "voicemail_number" });
    expect((await row(a.tenantId)).updated_at).toBe(before.updated_at);
  });

  it("managers and staff are refused and nothing changes", async () => {
    for (const m of [manager, staff]) {
      as(m);
      const before = await row(a.tenantId);
      const r = await saveBusinessSettings({ tenantId: a.tenantId, name: "Hijacked", timezone: before.timezone, voicemailNumber: "", expectedUpdatedAt: before.updated_at });
      expect(r).toEqual({ ok: false, code: "forbidden" });
      expect(await row(a.tenantId)).toEqual(before);
    }
  });

  it("[X] the function itself answers not_found for another business, writes nothing and audits nothing", async () => {
    const before = await row(b.tenantId);
    const { data, error } = await owner.client.rpc("tenant_settings_save", {
      p_tenant_id: b.tenantId,
      p_name: "Hijacked",
      p_timezone: "America/Chicago",
      p_voicemail_number: null,
      p_expected_updated_at: before.updated_at,
    });
    expect(error).toBeNull();
    expect(data).toEqual({ error: "not_found" });
    expect(await row(b.tenantId)).toEqual(before);
    expect(await auditRows(b.tenantId)).toHaveLength(0);
    // An owner of B can still save B.
    as(outsider);
    const own = await saveBusinessSettings({ tenantId: b.tenantId, name: "Bravo Own Save (synthetic)", timezone: before.timezone, voicemailNumber: "", expectedUpdatedAt: before.updated_at });
    expect(own.ok).toBe(true);
  });

  it("clients cannot write the tenants table directly", async () => {
    const before = await row(a.tenantId);
    const { data } = await owner.client.from("tenants").update({ name: "Direct write" }).eq("id", a.tenantId).select("id");
    expect(data ?? []).toHaveLength(0);
    expect((await row(a.tenantId)).name).toBe(before.name);
  });
});

describe("the tenant switcher", () => {
  it("[X] refuses a tenant the user is not an active member of, and leaves the cookie as it was", async () => {
    as(multi, a.tenantId);
    // not a member at all
    expect(await switchTenant({ tenantId: outsider.userId })).toEqual({ ok: false, code: "forbidden" });
    const other = await createTenant(db, "set-x");
    try {
      expect(await switchTenant({ tenantId: other.tenantId })).toEqual({ ok: false, code: "forbidden" });
      // a membership that was removed (active = false)
      expect(await switchTenant({ tenantId: c.tenantId })).toEqual({ ok: false, code: "forbidden" });
      // a suspended tenant
      expect(await switchTenant({ tenantId: s.tenantId })).toEqual({ ok: false, code: "forbidden" });
      // not a uuid
      expect(await switchTenant({ tenantId: "not-a-uuid" })).toEqual({ ok: false, code: "invalid" });
    } finally {
      await deleteTenant(db, other.tenantId);
    }
    expect(h.jar.get("active_tenant")?.value).toBe(a.tenantId);
  });

  it("sets the cookie for an active membership, with the safe attributes, and the next request opens that tenant", async () => {
    as(multi);
    // No cookie: the first tenant by name is open.
    const first = await requireRoleNoPageCheck(["owner", "manager", "staff"]);
    expect([a.tenantId, b.tenantId]).toContain(first.active.tenantId);

    expect(await switchTenant({ tenantId: b.tenantId })).toEqual({ ok: true });
    const cookie = h.jar.get("active_tenant");
    expect(cookie?.value).toBe(b.tenantId);
    expect(cookie?.options).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/" });
    const now = await requireRoleNoPageCheck(["owner", "manager", "staff"]);
    expect(now.active.tenantId).toBe(b.tenantId);
    expect(now.active.role).toBe("staff");

    expect(await switchTenant({ tenantId: a.tenantId })).toEqual({ ok: true });
    expect((await requireRoleNoPageCheck(["owner"])).active.tenantId).toBe(a.tenantId);
  });

  it("answers unauthenticated for a signed-out caller and never writes the cookie", async () => {
    h.client = {
      auth: { getClaims: async () => ({ data: null }) },
    };
    h.jar.clear();
    expect(await switchTenant({ tenantId: a.tenantId })).toEqual({ ok: false, code: "unauthenticated" });
    expect(h.jar.has("active_tenant")).toBe(false);
  });
});
