/**
 * The Customers server actions themselves (src/modules/customers/actions.ts), run against the local database with
 * a signed-in member's own client. Only the two things a request would supply are replaced: which member is
 * calling, and the cache refresh. Everything else (Zod, the role check, the audited function, the answer
 * mapping) is the real code. Synthetic tenant, 555-01xx numbers (L-008: only this file's own rows are asserted on).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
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
    requireRole: async (allowed: readonly MemberRole[]) => {
      const c = state.caller;
      if (!c) throw new actual.AuthorizationError("unauthenticated");
      if (!allowed.includes(c.role)) throw new actual.AuthorizationError("forbidden");
      return { userId: c.userId, memberships: [], active: { tenantId: state.tenantId, role: c.role } };
    },
  };
});

const { addNote, deleteNote, editNote, mergeContacts, restoreNote } = await import("@/modules/customers/actions");

const db = serviceClient();
let tenant: SyntheticTenant;
let owner: Caller;
let staff: Caller;
let otherStaff: Caller;
let contactA: string;
let contactB: string;
const userIds: string[] = [];

const as = (c: Caller) => {
  state.caller = c;
  state.tenantId = tenant.tenantId;
};

beforeAll(async () => {
  tenant = await createTenant(db, "cust-actions");
  const mk = async (role: MemberRole): Promise<Caller> => {
    const s = await createMemberSession(db, tenant.tenantId, role);
    userIds.push(s.userId);
    return { client: s.client, userId: s.userId, role };
  };
  owner = await mk("owner");
  staff = await mk("staff");
  otherStaff = await mk("staff");
  const contact = async (name: string, phone: string) =>
    (await db.from("contacts").insert({ tenant_id: tenant.tenantId, name, phone_e164: phone }).select("id").single()).data!.id as string;
  contactA = await contact("Action A", "+15550180001");
  contactB = await contact("Action B", "+15550180002");
});

afterAll(async () => {
  await deleteTenant(db, tenant.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("mergeContacts through the server action", () => {
  it("is refused for staff, and nothing is merged", async () => {
    as(staff);
    expect(await mergeContacts({ tenantId: tenant.tenantId, fromId: contactB, intoId: contactA })).toEqual({ ok: false, code: "forbidden" });
    const { data } = await db.from("contacts").select("merged_into_id").eq("id", contactB).single();
    expect(data!.merged_into_id).toBeNull();
  });
});

describe("notes of other people", () => {
  async function ownerNote(body: string): Promise<string> {
    as(owner);
    const r = await addNote({ tenantId: tenant.tenantId, contactId: contactA, body });
    if (!r.ok) throw new Error("setup: note not added");
    return r.eventId;
  }
  const bodyOf = async (id: string) => (await db.from("contact_events").select("body, deleted_at").eq("id", id).single()).data!;

  it("staff cannot edit, delete or restore a note someone else wrote, and the answer says it is not allowed", async () => {
    const id = await ownerNote("Owner wrote this");
    as(staff);
    expect(await editNote({ tenantId: tenant.tenantId, eventId: id, body: "Changed by staff" })).toEqual({ ok: false, code: "forbidden" });
    expect(await deleteNote({ tenantId: tenant.tenantId, eventId: id })).toEqual({ ok: false, code: "forbidden" });
    expect(await restoreNote({ tenantId: tenant.tenantId, eventId: id })).toEqual({ ok: false, code: "forbidden" });
    expect(await bodyOf(id)).toEqual({ body: "Owner wrote this", deleted_at: null });
  });

  it("staff cannot touch another staff member's note either", async () => {
    as(otherStaff);
    const added = await addNote({ tenantId: tenant.tenantId, contactId: contactA, body: "Other staff note" });
    if (!added.ok) throw new Error("setup");
    as(staff);
    expect(await editNote({ tenantId: tenant.tenantId, eventId: added.eventId, body: "Nope" })).toEqual({ ok: false, code: "forbidden" });
  });

  it("an owner can change a staff member's note, and staff can change their own", async () => {
    as(staff);
    const own = await addNote({ tenantId: tenant.tenantId, contactId: contactA, body: "Mine" });
    if (!own.ok) throw new Error("setup");
    expect(await editNote({ tenantId: tenant.tenantId, eventId: own.eventId, body: "Mine, edited" })).toEqual({ ok: true });
    as(owner);
    expect(await editNote({ tenantId: tenant.tenantId, eventId: own.eventId, body: "Owner edit" })).toEqual({ ok: true });
    expect((await bodyOf(own.eventId)).body).toBe("Owner edit");
  });

  it("an unknown id and a note in another business both read as not found, never as not allowed", async () => {
    const other = await createTenant(db, "cust-actions-other");
    try {
      const { data: c } = await db.from("contacts").insert({ tenant_id: other.tenantId, name: "Elsewhere", phone_e164: "+15550180009" }).select("id").single();
      const { data: ev } = await db
        .from("contact_events")
        .insert({ tenant_id: other.tenantId, contact_id: c!.id, kind: "note", body: "Not yours", actor_user_id: null })
        .select("id")
        .single();
      as(staff);
      expect(await editNote({ tenantId: tenant.tenantId, eventId: randomUUID(), body: "x" })).toEqual({ ok: false, code: "not_found" });
      expect(await editNote({ tenantId: tenant.tenantId, eventId: ev!.id, body: "x" })).toEqual({ ok: false, code: "not_found" });
      expect(await deleteNote({ tenantId: tenant.tenantId, eventId: ev!.id })).toEqual({ ok: false, code: "not_found" });
    } finally {
      await deleteTenant(db, other.tenantId);
    }
  });
});
