// A platform admin with no business lands on the admin console, not the "no longer have access" notice.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { serviceClient } from "../support/local-db";
import { anonClient, createPlatformAdmin, createUserWithAuthenticator, type AdminPerson } from "../support/platform";

const h = vi.hoisted(() => ({ client: null as unknown as SupabaseClient }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));

const { requireMembership } = await import("@/modules/tenancy/context");

async function signedIn(p: AdminPerson) {
  const c = anonClient();
  const { error } = await c.auth.signInWithPassword({ email: p.email, password: p.password });
  if (error) throw error;
  return c;
}

describe("requireMembership with no business", () => {
  const db = serviceClient();
  let admin: AdminPerson;
  let plain: AdminPerson;
  beforeAll(async () => {
    admin = await createPlatformAdmin(db);
    plain = await createUserWithAuthenticator(db);
  });
  afterAll(async () => {
    await db.from("platform_admins").delete().eq("user_id", admin.userId);
    for (const p of [admin, plain]) await db.auth.admin.deleteUser(p.userId);
  });

  it("sends a platform admin to /admin", async () => {
    h.client = await signedIn(admin);
    await expect(requireMembership()).rejects.toThrow("redirect:/admin");
  });

  it("sends anyone else to /welcome, which makes a business only for a form sign-up and otherwise shows the no-membership notice", async () => {
    h.client = await signedIn(plain);
    await expect(requireMembership()).rejects.toThrow("redirect:/welcome");
  });
});
