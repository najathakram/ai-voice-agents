"use server";

import "server-only";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { activeTenantCookie, MEMBER_ROLES, sentTenantId } from "@/modules/tenancy/model";
import {
  PUBLIC_LINK_GAP_SECONDS,
  RESEND_GAP_SECONDS,
  normalizeEmail,
  parseAcceptAnswer,
  parseCreateAnswer,
  parseRemoveAnswer,
  parseSetRoleAnswer,
  parseSimpleAnswer,
  type InviteResult,
  type RemoveResult,
  type SendErrorCode,
  type SendState,
  type SetRoleResult,
  type TeamFailCode,
} from "@/modules/team/model";
import { sendInvitationEmail } from "@/modules/team/send";
import type { MemberRole } from "@/modules/tenancy/model";

/**
 * Team actions. Every business-changing call is one audited database function; the business is always the one in the
 * verified session, never one the caller names. `not_found` from the database is shown as "forbidden": a screen never
 * learns whether an id exists elsewhere. Resend, Cancel and the member actions run after `requireRole` proved the owner,
 * so there `not_found` means the invitation is not open (`invite_closed`), or the person is not on this team or the
 * caller's own role changed meanwhile (`member_gone`). Closed or removed, unknown and another business's: one answer.
 */
const Role = z.enum(MEMBER_ROLES);
const Id = z.uuid();

type Fail = { ok: false; code: TeamFailCode };
const fail = (code: TeamFailCode): Fail => ({ ok: false, code });

async function ownerTenant(input: unknown): Promise<{ tenantId: string } | Fail> {
  try {
    return { tenantId: (await requireRole(["owner"], sentTenantId(input))).active.tenantId };
  } catch (e) {
    if (e instanceof AuthorizationError) return fail(e.reason === "stale_tenant" ? "stale_tenant" : "forbidden");
    return fail("failed");
  }
}

/** The member actions' `not_found` (parsed as "forbidden"), seen after the owner was proven. */
function gone<T extends { ok: true } | Fail>(r: T): T | Fail {
  return !r.ok && r.code === "forbidden" ? fail("member_gone") : r;
}

function refresh() {
  revalidatePath("/settings/team");
}

/** Saves an invitation and sends its email. The owner always gets "saved" plus the recorded send state. */
export async function inviteMember(input: { tenantId: string; email: string; role: MemberRole }): Promise<InviteResult> {
  const email = normalizeEmail(input?.email);
  const role = Role.safeParse(input?.role);
  if (!email || !role.success) return fail("invalid");
  const who = await ownerTenant(input);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("invitation_create", { p_tenant_id: who.tenantId, p_email: email, p_role: role.data });
    if (error) return fail(error.code === "42501" ? "forbidden" : "failed");
    const made = parseCreateAnswer(data);
    if (!made.ok) return made;
    const sent = await sendInvitationEmail(made.invitationId, { tenantId: who.tenantId, minGapSeconds: RESEND_GAP_SECONDS });
    refresh();
    // Unpaid self-created business: the invitation is saved and nothing was sent. Say so, not "unknown".
    if (sent.status === "payment_required") return { ok: true, invitationId: made.invitationId, sendState: "not_sent", sendError: "payment_required" };
    if (sent.status !== "done") return { ok: true, invitationId: made.invitationId, sendState: "unknown", sendError: null };
    return { ok: true, invitationId: made.invitationId, sendState: sent.state, sendError: sent.error };
  } catch {
    return fail("failed");
  }
}

/** Resend for an open invitation of this business. A second send inside the gap is refused (`too_soon`). */
export async function resendInvitation(input: { tenantId: string; invitationId: string }): Promise<{ ok: true; sendState: SendState; sendError: SendErrorCode | null } | Fail> {
  const id = Id.safeParse(input?.invitationId);
  if (!id.success) return fail("invalid");
  const who = await ownerTenant(input);
  if ("ok" in who) return who;
  try {
    const sent = await sendInvitationEmail(id.data, { tenantId: who.tenantId, minGapSeconds: RESEND_GAP_SECONDS });
    refresh();
    if (sent.status === "done") return { ok: true, sendState: sent.state, sendError: sent.error };
    return fail(sent.status === "too_soon" || sent.status === "payment_required" ? sent.status : sent.status === "not_found" ? "invite_closed" : "failed");
  } catch {
    return fail("failed");
  }
}

export async function cancelInvitation(input: { tenantId: string; invitationId: string }): Promise<{ ok: true } | Fail> {
  const id = Id.safeParse(input?.invitationId);
  if (!id.success) return fail("invalid");
  const who = await ownerTenant(input);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("invitation_revoke", { p_tenant_id: who.tenantId, p_invitation_id: id.data });
    if (error) return fail("failed");
    const r = parseSimpleAnswer(data);
    if (r.ok) refresh();
    return !r.ok && r.code === "forbidden" ? fail("invite_closed") : r;
  } catch {
    return fail("failed");
  }
}

/** Undo of a role change is this same action with the previous role and the role the change made as `expectedRole`. */
export async function changeMemberRole(input: { tenantId: string; userId: string; role: MemberRole; expectedRole: MemberRole }): Promise<SetRoleResult> {
  const p = z.object({ userId: Id, role: Role, expectedRole: Role }).safeParse(input);
  if (!p.success) return fail("invalid");
  const who = await ownerTenant(input);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("membership_set_role", {
      p_tenant_id: who.tenantId,
      p_user_id: p.data.userId,
      p_role: p.data.role,
      p_expected_role: p.data.expectedRole,
    });
    if (error) return fail("failed");
    const r = parseSetRoleAnswer(data);
    refresh();
    return gone(r);
  } catch {
    return fail("failed");
  }
}

export async function removeMember(input: { tenantId: string; userId: string }): Promise<RemoveResult> {
  const p = z.object({ userId: Id }).safeParse(input);
  if (!p.success) return fail("invalid");
  const who = await ownerTenant(input);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("membership_remove", { p_tenant_id: who.tenantId, p_user_id: p.data.userId });
    if (error) return fail("failed");
    const r = parseRemoveAnswer(data);
    refresh();
    return gone(r);
  } catch {
    return fail("failed");
  }
}

/** Undo of a removal (the database allows it for 2 minutes). */
export async function restoreMember(input: { tenantId: string; userId: string; role: MemberRole }): Promise<{ ok: true } | Fail> {
  const p = z.object({ userId: Id, role: Role }).safeParse(input);
  if (!p.success) return fail("invalid");
  const who = await ownerTenant(input);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("membership_restore", {
      p_tenant_id: who.tenantId,
      p_user_id: p.data.userId,
      p_role: p.data.role,
    });
    if (error) return fail("failed");
    const r = parseSimpleAnswer(data);
    refresh();
    return gone(r);
  } catch {
    return fail("failed");
  }
}

/**
 * "Join" on /join. Needs a signed-in person, not a membership. The database matches the invitation to the verified
 * address of the session; then the open business is set to the one just joined.
 */
export async function acceptInvitation(input: { invitationId: string }): Promise<{ ok: true } | { ok: false; code: "not_found" | "expired" | "failed" | "unauthenticated" }> {
  const id = Id.safeParse(input?.invitationId);
  if (!id.success) return { ok: false, code: "not_found" };
  try {
    const supabase = await createClient();
    const { data: claims } = await supabase.auth.getClaims();
    if (!claims?.claims?.sub) return { ok: false, code: "unauthenticated" };
    const { data, error } = await supabase.rpc("invitation_accept", { p_invitation_id: id.data });
    if (error) return { ok: false, code: "failed" };
    const r = parseAcceptAnswer(data);
    if (!r.ok) return r;
    // The database just proved this person is an active member of that business: remember it as the open one.
    const c = activeTenantCookie(r.tenantId);
    (await cookies()).set(c.name, c.value, c.options);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/**
 * "Send me a new link" on the expired-link page. Public (the person is not signed in). It never takes an address: the
 * email goes to the address stored on the invitation, at most once in 10 minutes and 5 times over the invitation's life
 * (and never for a suspended business), and the answer is the same whether or not the invitation is still open.
 */
export async function requestNewLink(input: { invitationId: string }): Promise<{ ok: true }> {
  const id = Id.safeParse(input?.invitationId);
  if (!id.success) return { ok: true };
  try {
    await sendInvitationEmail(id.data, { tenantId: null, minGapSeconds: PUBLIC_LINK_GAP_SECONDS });
  } catch {
    // The answer does not change: nothing here tells a caller whether anything was sent.
  }
  return { ok: true };
}
