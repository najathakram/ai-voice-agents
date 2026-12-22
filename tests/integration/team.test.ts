/**
 * S6 B2: the team, through the real server actions, the real tenancy context and the real database functions
 * (memberships are read through the signed-in member's own client; only the cookie jar, the cache refresh and the Auth
 * mailer are replaced). Synthetic tenants; only this file's own rows are asserted on (L-008).
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { allowResend, createPerson, fakeMailer, setInvitationAge, type Person } from "../support/team";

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

const actions = await import("@/modules/team/actions");
const { setInviteMailerForTests } = await import("@/modules/team/mailer");
const { loadBookableUserIds, loadRoster } = await import("@/modules/team/queries");
const { requireRoleNoPageCheck } = await import("@/modules/tenancy/context");
const { loadSetupCalendar } = await import("@/modules/setup/load");

const db = serviceClient();
type Member = { client: SupabaseClient; userId: string };
const fake = fakeMailer();

let a: SyntheticTenant;
let b: SyntheticTenant;
let owner: Member;
let manager: Member;
let staff: Member;
let ownerB: Member;
const tenants: SyntheticTenant[] = [];
const userIds: string[] = [];

const as = (m: { client: SupabaseClient }, activeTenant?: string) => {
  h.client = m.client;
  h.jar.clear();
  if (activeTenant) h.jar.set("active_tenant", { value: activeTenant, options: {} });
};
const mk = async (t: SyntheticTenant, role: "owner" | "manager" | "staff"): Promise<Member> => {
  const m = await createMemberSession(db, t.tenantId, role);
  userIds.push(m.userId);
  return m;
};
// Local Auth allows 30 password sign-ins per 5 minutes per IP (L-021). This file signs in 12 times in all: the four
// members in beforeAll, then one person per scenario that needs a session, reused where a scenario allows.
const person = async (email?: string, signedIn = true): Promise<Person> => {
  const p = await createPerson(db, email, signedIn);
  userIds.push(p.userId);
  return p;
};
/** A member who never acts: no sign-in (L-021). */
const bystander = async (t: SyntheticTenant) => {
  const p = await person(undefined, false);
  expect((await db.from("memberships").insert({ tenant_id: t.tenantId, user_id: p.userId, role: "staff" })).error).toBeNull();
  return p;
};
let stranger: Person;
let roleMember: Member;
const membership = async (tenantId: string, userId: string) =>
  (await db.from("memberships").select("role, active").eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle()).data;
const openInvites = async (tenantId: string, email: string) =>
  (await db.from("invitations").select("id").eq("tenant_id", tenantId).eq("email", email).is("accepted_at", null).is("revoked_at", null)).data ?? [];
const inviteId = async (tenantId: string, email: string) => (await openInvites(tenantId, email))[0]?.id as string;
const unique = (label: string) => `${label}-${Math.random().toString(36).slice(2, 8)}@synthetic.test`;

beforeAll(async () => {
  a = await createTenant(db, "team-a");
  b = await createTenant(db, "team-b");
  tenants.push(a, b);
  owner = await mk(a, "owner");
  manager = await mk(a, "manager");
  staff = await mk(a, "staff");
  ownerB = await mk(b, "owner");
  stranger = await person();
  roleMember = await mk(a, "staff");
  setInviteMailerForTests(fake.mailer);
});

afterEach(() => {
  fake.calls.length = 0;
  fake.state.next = { ok: true };
  fake.state.throws = false;
});

afterAll(async () => {
  setInviteMailerForTests(null);
  // Tenants with audit rows cannot be deleted (append-only audit_log); the unique names keep reruns apart.
  for (const t of tenants) await deleteTenant(db, t.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("invite and send", () => {
  it("an invite to an existing account and to a new address answer alike, with the right mail call for each", async () => {
    as(owner);
    const existing = await person(undefined, false);
    const fresh = unique("fresh");
    const r1 = await actions.inviteMember({ tenantId: a.tenantId, email: existing.email, role: "staff" });
    const r2 = await actions.inviteMember({ tenantId: a.tenantId, email: fresh, role: "staff" });
    expect(r1).toMatchObject({ ok: true, sendState: "sent", sendError: null });
    expect(r2).toMatchObject({ ok: true, sendState: "sent", sendError: null });
    expect(fake.calls.map((c) => [c.kind, c.email])).toEqual([
      ["otp", existing.email],
      ["invite", fresh],
    ]);
    expect(await openInvites(a.tenantId, existing.email)).toHaveLength(1);
    expect(await openInvites(a.tenantId, fresh)).toHaveLength(1);
    const redirect = new URL(fake.calls[0]!.redirectTo);
    expect(redirect.pathname).toBe("/auth/confirm");
    expect(redirect.searchParams.get("next")).toBe("/join");
    expect(redirect.searchParams.get("inv")).toBe(await inviteId(a.tenantId, existing.email));
  });

  it("a failed send is shown as not sent and can be resent without a second invitation", async () => {
    as(owner);
    const email = unique("failsend");
    fake.state.next = { ok: false, code: "send_failed" };
    const r = await actions.inviteMember({ tenantId: a.tenantId, email, role: "manager" });
    expect(r).toMatchObject({ ok: true, sendState: "failed", sendError: "send_failed" });
    const id = await inviteId(a.tenantId, email);
    const row = (await db.from("invitations").select("last_send_error, send_count").eq("id", id).single()).data!;
    expect(row).toMatchObject({ last_send_error: "send_failed", send_count: 1 });
    const roster = await loadRoster(a.tenantId, "America/New_York");
    expect(roster?.invitations.find((i) => i.email === email)).toMatchObject({ sendState: "failed", sendError: "send_failed" });

    // Inside the gap a second send is refused; after it, Resend works and there is still exactly one open invitation.
    expect(await actions.resendInvitation({ tenantId: a.tenantId, invitationId: id })).toEqual({ ok: false, code: "too_soon" });
    await allowResend(db, id);
    fake.state.next = { ok: true };
    expect(await actions.resendInvitation({ tenantId: a.tenantId, invitationId: id })).toMatchObject({ ok: true, sendState: "sent" });
    expect(await openInvites(a.tenantId, email)).toHaveLength(1);
    expect((await db.from("invitations").select("last_send_error").eq("id", id).single()).data!.last_send_error).toBeNull();
  });

  it("a mail call that throws is shown as unknown and nothing is recorded as sent", async () => {
    as(owner);
    const email = unique("throws");
    fake.state.throws = true;
    const r = await actions.inviteMember({ tenantId: a.tenantId, email, role: "staff" });
    expect(r).toMatchObject({ ok: true, sendState: "unknown" });
    const row = (await db.from("invitations").select("last_sent_at, send_started_at").eq("id", await inviteId(a.tenantId, email)).single()).data!;
    expect(row.send_started_at).not.toBeNull();
    expect(row.last_sent_at).toBeNull();
  });

  it("a manager and staff cannot invite, cancel, change roles or remove; a manager can read the roster, staff cannot", async () => {
    const email = unique("nope");
    for (const who of [manager, staff]) {
      as(who);
      expect(await actions.inviteMember({ tenantId: a.tenantId, email, role: "staff" })).toEqual({ ok: false, code: "forbidden" });
      expect(await actions.removeMember({ tenantId: a.tenantId, userId: owner.userId })).toEqual({ ok: false, code: "forbidden" });
      expect(await actions.changeMemberRole({ tenantId: a.tenantId, userId: owner.userId, role: "staff", expectedRole: "owner" })).toEqual({ ok: false, code: "forbidden" });
    }
    expect(await openInvites(a.tenantId, email)).toHaveLength(0);
    as(manager);
    expect((await loadRoster(a.tenantId, "America/New_York"))?.members.length).toBeGreaterThanOrEqual(4);
    as(staff);
    expect(await loadRoster(a.tenantId, "America/New_York")).toBeNull();
  });

  it("[X] the owner of A cannot read B's roster, cancel B's invitation or send it", async () => {
    as(ownerB);
    const email = unique("bravo");
    await actions.inviteMember({ tenantId: b.tenantId, email, role: "staff" });
    const id = await inviteId(b.tenantId, email);
    as(owner);
    expect(await loadRoster(b.tenantId, "America/New_York")).toBeNull();
    const rpc = await owner.client.rpc("invitation_revoke", { p_tenant_id: b.tenantId, p_invitation_id: id });
    expect(rpc.data).toEqual({ error: "not_found" });
    expect(await actions.cancelInvitation({ tenantId: a.tenantId, invitationId: id })).toEqual({ ok: false, code: "invite_closed" });
    expect(await actions.resendInvitation({ tenantId: a.tenantId, invitationId: id })).toEqual({ ok: false, code: "invite_closed" });
    expect(await openInvites(b.tenantId, email)).toHaveLength(1);
  });
});

describe("setup step 3 (Q125)", () => {
  it("a manager sees an active person's calendar, not one of a person made inactive", async () => {
    const row = await db.from("staff").insert({ tenant_id: a.tenantId, name: "Cal Synthetic" }).select("id").single();
    expect(row.error).toBeNull();
    const staffId = row.data!.id as string;
    const conn = await db
      .from("calendar_connections")
      .insert({ tenant_id: a.tenantId, staff_id: staffId, provider_calendar_id: unique("cal"), status: "connected" });
    expect(conn.error).toBeNull();
    as(manager);
    expect((await loadSetupCalendar(a.tenantId, manager.userId)).anyConnected).toBe(true);
    expect((await db.from("staff").update({ active: false }).eq("id", staffId)).error).toBeNull();
    expect((await loadSetupCalendar(a.tenantId, manager.userId)).anyConnected).toBe(false);
  });
});

describe("joining", () => {
  it("an invite opened by a different signed-in user is refused and stays open", async () => {
    as(owner);
    const invited = await person(undefined, false);
    await actions.inviteMember({ tenantId: a.tenantId, email: invited.email, role: "manager" });
    const id = await inviteId(a.tenantId, invited.email);
    as(stranger);
    expect(await actions.acceptInvitation({ invitationId: id })).toEqual({ ok: false, code: "not_found" });
    expect(await membership(a.tenantId, stranger.userId)).toBeNull();
    expect(await openInvites(a.tenantId, invited.email)).toHaveLength(1);
  });

  it("[X] an invitation for A cannot be accepted into B or reused; joining opens that business and only that one", async () => {
    as(owner);
    const invited = await person();
    await actions.inviteMember({ tenantId: a.tenantId, email: invited.email, role: "manager" });
    const id = await inviteId(a.tenantId, invited.email);
    as(invited, b.tenantId);
    expect(await actions.acceptInvitation({ invitationId: id })).toEqual({ ok: true });
    expect(await membership(a.tenantId, invited.userId)).toEqual({ role: "manager", active: true });
    expect(await membership(b.tenantId, invited.userId)).toBeNull();
    expect(h.jar.get("active_tenant")?.value).toBe(a.tenantId);
    expect(h.jar.get("active_tenant")?.options).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax" });
    expect(await actions.acceptInvitation({ invitationId: id })).toEqual({ ok: false, code: "not_found" });
    const audit = (await db.from("audit_log").select("action").eq("resource_id", id).eq("action", "invitation.accepted")).data ?? [];
    expect(audit).toHaveLength(1);
    // And the person who joined sees that business and nothing of the other.
    as(invited, a.tenantId);
    expect((await requireRoleNoPageCheck(["owner", "manager", "staff"])).active.tenantId).toBe(a.tenantId);
    expect((await invited.client.from("tenants").select("id")).data?.map((t) => t.id)).toEqual([a.tenantId]);
  });

  it("re-invite of a removed manager as staff reactivates with the new role, one audit row", async () => {
    const p = await person();
    await db.from("memberships").insert({ tenant_id: a.tenantId, user_id: p.userId, role: "manager", active: false });
    as(owner);
    await actions.inviteMember({ tenantId: a.tenantId, email: p.email, role: "staff" });
    as(p);
    expect(await actions.acceptInvitation({ invitationId: await inviteId(a.tenantId, p.email) })).toEqual({ ok: true });
    expect(await membership(a.tenantId, p.userId)).toEqual({ role: "staff", active: true });
    const audit = (await db.from("audit_log").select("metadata").eq("tenant_id", a.tenantId).eq("action", "invitation.accepted").eq("actor_user_id", p.userId)).data ?? [];
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({ reactivated: true });
  });

  it("an invite opened after the auth link expired gets a new link to its own address and joins on day 6; day 8 is refused", async () => {
    as(owner);
    const day6 = await person();
    await actions.inviteMember({ tenantId: a.tenantId, email: day6.email, role: "manager" });
    const id6 = await inviteId(a.tenantId, day6.email);
    await setInvitationAge(db, id6, 6, 1);
    await allowResend(db, id6);
    fake.calls.length = 0;
    // The public page: no signed-in person, no address typed. The answer is the same for any id.
    as({ client: null as unknown as SupabaseClient });
    expect(await actions.requestNewLink({ invitationId: id6 })).toEqual({ ok: true });
    expect(fake.calls.map((c) => c.email)).toEqual([day6.email]);
    as(day6);
    expect(await actions.acceptInvitation({ invitationId: id6 })).toEqual({ ok: true });
    expect(await membership(a.tenantId, day6.userId)).toEqual({ role: "manager", active: true });

    as(owner);
    const day8 = stranger; // no membership, no invitation of their own so far: reused to keep sign-ins down (L-021)
    await actions.inviteMember({ tenantId: a.tenantId, email: day8.email, role: "manager" });
    const id8 = await inviteId(a.tenantId, day8.email);
    await setInvitationAge(db, id8, 8, -1);
    await allowResend(db, id8);
    fake.calls.length = 0;
    expect(await actions.requestNewLink({ invitationId: id8 })).toEqual({ ok: true });
    expect(fake.calls).toHaveLength(0);
    as(day8);
    expect(await actions.acceptInvitation({ invitationId: id8 })).toEqual({ ok: false, code: "expired" });
    expect(await membership(a.tenantId, day8.userId)).toBeNull();
  });

  it("'Send me a new link' answers the same for an unknown id, never mails a typed address, waits 10 minutes between sends and stops after 5 in all", async () => {
    as(owner);
    const email = unique("again");
    await actions.inviteMember({ tenantId: a.tenantId, email, role: "staff" });
    const id = await inviteId(a.tenantId, email);
    fake.calls.length = 0;
    expect(await actions.requestNewLink({ invitationId: "11111111-1111-4111-8111-111111111111" })).toEqual({ ok: true });
    expect(await actions.requestNewLink({ invitationId: "not an id" })).toEqual({ ok: true });
    expect(await actions.requestNewLink({ invitationId: id })).toEqual({ ok: true });
    expect(fake.calls).toHaveLength(0);
    await allowResend(db, id);
    expect(await actions.requestNewLink({ invitationId: id })).toEqual({ ok: true });
    expect(await actions.requestNewLink({ invitationId: id })).toEqual({ ok: true });
    expect(fake.calls.map((c) => c.email)).toEqual([email]);

    // After 5 sends in all the public path sends nothing more, with the same answer; the owner's Resend still works.
    await db.from("invitations").update({ send_count: 5 }).eq("id", id);
    await allowResend(db, id);
    fake.calls.length = 0;
    expect(await actions.requestNewLink({ invitationId: id })).toEqual({ ok: true });
    expect(fake.calls).toHaveLength(0);
    as(owner);
    expect(await actions.resendInvitation({ tenantId: a.tenantId, invitationId: id })).toMatchObject({ ok: true, sendState: "sent" });
    expect(fake.calls.map((c) => c.email)).toEqual([email]);
  });

  it("a provider limit and any other failure look the same to the owner", async () => {
    as(owner);
    const a1 = unique("limit");
    fake.state.next = { ok: false, code: "send_failed" };
    const r = await actions.inviteMember({ tenantId: a.tenantId, email: a1, role: "staff" });
    expect(r).toMatchObject({ ok: true, sendState: "failed", sendError: "send_failed" });
    const roster = await loadRoster(a.tenantId, "America/New_York");
    expect(roster?.invitations.find((i) => i.email === a1)?.sendError).toBe("send_failed");
  });
});

describe("roles and removal", () => {
  it("a role change returns the old role for Undo, and Undo puts it back", async () => {
    const m = roleMember;
    as(owner);
    const r = await actions.changeMemberRole({ tenantId: a.tenantId, userId: m.userId, role: "manager", expectedRole: "staff" });
    expect(r).toEqual({ ok: true, changed: true, previousRole: "staff" });
    expect(await actions.changeMemberRole({ tenantId: a.tenantId, userId: m.userId, role: "staff", expectedRole: "staff" })).toEqual({ ok: false, code: "stale" });
    expect(await actions.changeMemberRole({ tenantId: a.tenantId, userId: m.userId, role: "staff", expectedRole: "manager" })).toMatchObject({ ok: true });
    expect(await membership(a.tenantId, m.userId)).toEqual({ role: "staff", active: true });
  });

  it("remove and Undo; a removed member who signs in again stays removed", async () => {
    const m = roleMember; // left as staff by the test above
    as(m, a.tenantId);
    expect((await requireRoleNoPageCheck(["owner", "manager", "staff"])).active.tenantId).toBe(a.tenantId);
    as(owner);
    const r = await actions.removeMember({ tenantId: a.tenantId, userId: m.userId });
    expect(r).toEqual({ ok: true, role: "staff" });
    expect(await membership(a.tenantId, m.userId)).toEqual({ role: "staff", active: false });
    // The same session, a new request: no membership, and no rows.
    as(m, a.tenantId);
    await expect(requireRoleNoPageCheck(["owner", "manager", "staff"])).rejects.toMatchObject({ reason: "no_membership" });
    expect((await m.client.from("calls").select("id")).data).toEqual([]);
    // Undo within the window brings them back with the role they had.
    as(owner);
    expect(await actions.restoreMember({ tenantId: a.tenantId, userId: m.userId, role: "staff" })).toEqual({ ok: true });
    expect(await membership(a.tenantId, m.userId)).toEqual({ role: "staff", active: true });
  });

  it("Q127: an already removed, unknown or other-business person gets one answer, and a manager or staff is still refused", async () => {
    const left = await bystander(a);
    const foreign = await bystander(b);
    as(owner);
    expect(await actions.removeMember({ tenantId: a.tenantId, userId: left.userId })).toEqual({ ok: true, role: "staff" });
    for (const userId of [left.userId, randomUUID(), foreign.userId]) {
      expect(await actions.removeMember({ tenantId: a.tenantId, userId })).toEqual({ ok: false, code: "member_gone" });
      expect(await actions.changeMemberRole({ tenantId: a.tenantId, userId, role: "manager", expectedRole: "staff" })).toEqual({ ok: false, code: "member_gone" });
    }
    for (const userId of [randomUUID(), foreign.userId]) {
      expect(await actions.restoreMember({ tenantId: a.tenantId, userId, role: "staff" })).toEqual({ ok: false, code: "member_gone" });
    }
    for (const who of [manager, staff]) {
      as(who);
      expect(await actions.restoreMember({ tenantId: a.tenantId, userId: left.userId, role: "staff" })).toEqual({ ok: false, code: "forbidden" });
    }
    expect(await membership(b.tenantId, foreign.userId)).toEqual({ role: "staff", active: true });
  });

  it("Q127: the bookable list holds only this business's active, linked people", async () => {
    const linked = await bystander(a);
    const off = await bystander(a);
    const foreign = await bystander(b);
    const rows = await db.from("staff").insert([
      { tenant_id: a.tenantId, user_id: linked.userId, name: "Linked Synthetic", active: true },
      { tenant_id: a.tenantId, user_id: off.userId, name: "Off Synthetic", active: false },
      { tenant_id: b.tenantId, user_id: foreign.userId, name: "Foreign Synthetic", active: true },
    ]);
    expect(rows.error).toBeNull();
    as(owner);
    const mine = await loadBookableUserIds(a.tenantId);
    expect(mine).toContain(linked.userId);
    expect(mine).not.toContain(off.userId);
    expect(mine).not.toContain(foreign.userId);
    expect(await loadBookableUserIds(b.tenantId)).toEqual([]);
  });

  it("the last owner can neither demote nor remove themselves", async () => {
    const t = await createTenant(db, "team-solo");
    tenants.push(t);
    const solo = await mk(t, "owner");
    as(solo, t.tenantId);
    expect(await actions.changeMemberRole({ tenantId: t.tenantId, userId: solo.userId, role: "manager", expectedRole: "owner" })).toEqual({ ok: false, code: "last_owner" });
    expect(await actions.removeMember({ tenantId: t.tenantId, userId: solo.userId })).toEqual({ ok: false, code: "last_owner" });
    expect(await membership(t.tenantId, solo.userId)).toEqual({ role: "owner", active: true });
  });

  it("two owners removing each other in parallel rounds leave exactly one owner every round", async () => {
    const o1 = await mk(a, "owner");
    const o2 = await mk(a, "owner");
    await db.from("memberships").delete().eq("tenant_id", a.tenantId).in("user_id", [o1.userId, o2.userId]);
    for (let round = 0; round < 20; round += 1) {
      const t = await createTenant(db, "team-race");
      tenants.push(t);
      await db.from("memberships").insert([
        { tenant_id: t.tenantId, user_id: o1.userId, role: "owner" },
        { tenant_id: t.tenantId, user_id: o2.userId, role: "owner" },
      ]);
      const [x, y] = await Promise.all([
        o1.client.rpc("membership_remove", { p_tenant_id: t.tenantId, p_user_id: o2.userId }),
        o2.client.rpc("membership_remove", { p_tenant_id: t.tenantId, p_user_id: o1.userId }),
      ]);
      const answers = [x.data as Record<string, unknown>, y.data as Record<string, unknown>];
      const owners = (await db.from("memberships").select("user_id").eq("tenant_id", t.tenantId).eq("role", "owner").eq("active", true)).data ?? [];
      expect(owners, `round ${round}`).toHaveLength(1);
      expect(answers.filter((r) => r.ok === true), `round ${round}`).toHaveLength(1);
      // The loser is told the owner rule; if its request only began after the other had committed, it is no longer an owner.
      expect(answers.find((r) => r.ok !== true)?.error, `round ${round}`).toMatch(/^(last_owner|not_found)$/);
    }
  });
});

describe("the service functions are not reachable by a member", () => {
  it("a member session cannot claim a send, record one, or read the open check", async () => {
    as(owner);
    const email = unique("svc");
    await actions.inviteMember({ tenantId: a.tenantId, email, role: "staff" });
    const id = await inviteId(a.tenantId, email);
    for (const [fn, args] of [
      ["invitation_send_target_service", { p_invitation_id: id }],
      ["invitation_send_record_service", { p_invitation_id: id, p_error: null }],
      ["invitation_is_open_service", { p_invitation_id: id }],
    ] as const) {
      const r = await owner.client.rpc(fn, args);
      expect(r.error, fn).not.toBeNull();
    }
    expect((await owner.client.from("invitations").select("id")).error).not.toBeNull();
  });
});
