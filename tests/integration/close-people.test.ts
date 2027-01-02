/**
 * Q190 cases 17 and 18: scripts/close-people.mjs makes a former person of a closed business anonymous with the soft delete of
 * Supabase Auth, and leaves everyone else alone. Real Auth users; auth tables are read as the database owner. Synthetic data only.
 */
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { closePerson } from "../../scripts/close-people.mjs";
import { deleteTenant, serviceClient } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";
import { anonClient } from "../support/platform";

const db = serviceClient();
const NAME = "Former Fiona (synthetic)";

async function person() {
  const email = `q190-${randomUUID().slice(0, 8)}@synthetic.test`;
  const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: NAME } });
  if (error) throw error;
  return { userId: data.user.id, email, password };
}

// Not deleted afterwards when it has audit rows: they are append-only.
async function business(signedUpBy: string | null = null) {
  const { data, error } = await db
    .from("tenants")
    .insert({ slug: `q190-${randomUUID().slice(0, 8)}`, name: "Q190 closed (synthetic)", status: "suspended", signed_up_by: signedUpBy })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

/** One audit row of the business: the trace of a person there, as actor or as resource. */
async function trace(tenantId: string, who: { actor_user_id: string } | { resource_id: string }) {
  const { error } = await db.from("audit_log").insert({ tenant_id: tenantId, actor_kind: "user", action: "q190.seed", resource_type: "user", ...who });
  if (error) throw error;
}

async function join(tenantId: string, userId: string, active = true) {
  const { error } = await db.from("memberships").insert({ tenant_id: tenantId, user_id: userId, role: "staff", active });
  if (error) throw error;
}

/** What Auth still holds about a person. Throws when the auth.users row is gone. */
function authState(userId: string) {
  return JSON.parse(
    ownerSql(`select json_build_object('email', u.email, 'meta', u.raw_user_meta_data::text, 'deleted', u.deleted_at is not null,
      'sessions', (select count(*) from auth.sessions s where s.user_id = u.id),
      'identities', coalesce((select string_agg(i.provider_id || ' ' || i.identity_data::text, ' ') from auth.identities i where i.user_id = u.id), ''))
      from auth.users u where u.id = '${userId}'`),
  ) as { email: string; meta: string | null; deleted: boolean; sessions: number; identities: string };
}

/** The answer for a person, with --run, and proof that Auth holds the same about them as before. */
async function refused(tenantId: string, userId: string) {
  const before = authState(userId);
  const answer = await closePerson(db, tenantId, userId, true);
  expect(authState(userId)).toEqual(before);
  return answer;
}

describe("closePerson", () => {
  it("case 17: a former member is made anonymous, the user row and the audit rows stay, a second run is harmless", async () => {
    const who = await person();
    const closed = await business();
    await join(closed, who.userId);
    const client = anonClient();
    expect((await client.auth.signInWithPassword({ email: who.email, password: who.password })).error).toBeNull();
    await trace(closed, { actor_user_id: who.userId });
    expect((await db.from("memberships").delete().eq("user_id", who.userId)).error).toBeNull();

    const before = authState(who.userId);
    expect(before.sessions).toBeGreaterThan(0);
    expect(before.identities).toContain(who.email);
    expect(before.meta).toContain(NAME);

    expect(await closePerson(db, closed, who.userId, true)).toBe("closed");

    const after = authState(who.userId);
    expect(after.deleted).toBe(true);
    expect(after.email).not.toContain(who.email);
    expect(after.meta ?? "").not.toContain(NAME);
    expect(after.meta ?? "").not.toContain(who.email);
    expect(after.sessions).toBe(0);
    expect(after.identities).not.toContain(who.email);
    expect(after.identities).not.toContain(NAME);
    expect((await client.auth.refreshSession()).error).not.toBeNull();
    expect((await anonClient().auth.signInWithPassword({ email: who.email, password: who.password })).error).not.toBeNull();
    const rows = await db.from("audit_log").select("action").eq("actor_user_id", who.userId);
    expect(rows.data).toEqual([{ action: "q190.seed" }]);

    expect(await closePerson(db, closed, who.userId, true)).toBe("closed");
    expect(authState(who.userId)).toEqual(after);
  });

  it("case 18: a member of another business, active or inactive, is refused and nothing changes", async () => {
    const closed = await business();
    const other = await business();
    for (const active of [true, false]) {
      const who = await person();
      await trace(closed, { actor_user_id: who.userId });
      await join(other, who.userId, active);
      expect(await refused(closed, who.userId)).toBe("member");
    }
    await deleteTenant(db, other);
  });

  it("case 18: a platform admin is refused and nothing changes", async () => {
    const who = await person();
    const closed = await business();
    await trace(closed, { actor_user_id: who.userId });
    expect((await db.from("platform_admins").insert({ user_id: who.userId })).error).toBeNull();
    try {
      expect(await refused(closed, who.userId)).toBe("platform_admin");
    } finally {
      await db.from("platform_admins").delete().eq("user_id", who.userId);
    }
  });

  it("case 18: a person with no trace in this business is refused, even with a trace in another", async () => {
    const who = await person();
    await trace(await business(), { actor_user_id: who.userId });
    await business(who.userId);
    expect(await refused(await business(), who.userId)).toBe("not_of_business");
  });

  it("case 18: an unknown id is refused, with or without a trace", async () => {
    const closed = await business();
    const unknown = randomUUID();
    expect(await closePerson(db, closed, unknown, true)).toBe("not_of_business");
    await trace(closed, { resource_id: unknown });
    expect(await closePerson(db, closed, unknown, true)).toBe("not_found");
    expect(await closePerson(db, closed, unknown, false)).toBe("not_found");
  });

  it("case 18: without --run it only reports, for each kind of trace, also from the command line", async () => {
    const actor = await person();
    const resource = await person();
    const founder = await person();
    const closed = await business(founder.userId);
    await trace(closed, { actor_user_id: actor.userId });
    await trace(closed, { resource_id: resource.userId });
    for (const who of [actor, resource, founder]) {
      const before = authState(who.userId);
      expect(await closePerson(db, closed, who.userId, false)).toBe("would_close");
      expect(authState(who.userId)).toEqual(before);
    }
    const before = authState(actor.userId);
    const out = execFileSync(process.execPath, ["scripts/close-people.mjs", closed, actor.userId], { encoding: "utf8" });
    expect(out).toContain(`${actor.userId} would_close`);
    expect(authState(actor.userId)).toEqual(before);
  });

  /** A client whose read of one table fails. Otherwise the person has one audit row and nothing else. */
  function fake(failing: string | null, deleteError: { message: string } | null = null) {
    const deleteUser = vi.fn(async () => ({ error: deleteError }));
    const getUserById = vi.fn(async () => ({ data: { user: {} }, error: null }));
    const from = (table: string) => {
      const answer = table === failing ? { data: null, error: { message: "down" } } : { data: table === "audit_log" ? [{ id: 1 }] : [], error: null };
      const query = { select: () => query, eq: () => query, or: () => query, limit: async () => answer };
      return query;
    };
    return { client: { from, auth: { admin: { getUserById, deleteUser } } } as unknown as SupabaseClient, deleteUser };
  }

  it.each(["memberships", "platform_admins", "audit_log", "tenants"])("case 18: a failed read of %s refuses and deletes nothing", async (table) => {
    const { client, deleteUser } = fake(table);
    expect(await closePerson(client, randomUUID(), randomUUID(), true)).toBe("read_failed");
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("a delete that Auth refused is never reported as closed", async () => {
    expect(await closePerson(fake(null, { message: "down" }).client, randomUUID(), randomUUID(), true)).toBe("auth_failed");
  });

  it("when every read answers it asks Auth for the soft delete, never the hard one", async () => {
    const { client, deleteUser } = fake(null);
    const userId = randomUUID();
    expect(await closePerson(client, randomUUID(), userId, true)).toBe("closed");
    expect(deleteUser).toHaveBeenCalledExactlyOnceWith(userId, true);
  });
});
