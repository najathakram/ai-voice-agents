import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { parseAccess } from "@/modules/platform/model";
import { hasLiveInvitation } from "@/modules/team/model";
import { loadMyInvitations } from "@/modules/team/queries";
import {
  ACTIVE_TENANT_COOKIE,
  type MemberRole,
  type MembershipRow,
  type TenantContext,
  activeTenantCookie,
  chooseActiveMembership,
  pickSwitchTarget,
  roleAllows,
} from "./model";

export class AuthorizationError extends Error {
  constructor(public readonly reason: "unauthenticated" | "no_membership" | "stale_tenant" | "forbidden") {
    super(reason);
    this.name = "AuthorizationError";
  }
}

/**
 * Loads the signed-in user's active memberships through the USER's client, so RLS
 * (not this code) decides what is visible. Cached per request.
 */
const loadContext = cache(async (): Promise<TenantContext | null> => {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (!userId) return null;

  const { data, error } = await supabase
    .from("memberships")
    .select("tenant_id, role, tenants!inner(id, slug, name, timezone, status)")
    .eq("user_id", userId)
    .eq("active", true);
  if (error) throw new Error("membership lookup failed");

  const rows: MembershipRow[] = [];
  for (const r of data ?? []) {
    const t = Array.isArray(r.tenants) ? r.tenants[0] : r.tenants;
    if (!t) continue;
    rows.push({
      tenantId: r.tenant_id as string,
      role: r.role as MemberRole,
      tenant: {
        id: t.id as string,
        slug: t.slug as string,
        name: t.name as string,
        timezone: t.timezone as string,
        status: t.status as MembershipRow["tenant"]["status"],
      },
    });
  }

  const preferred = (await cookies()).get(ACTIVE_TENANT_COOKIE)?.value ?? null;
  const active = chooseActiveMembership(rows, preferred);
  if (!active) return { userId, memberships: rows, active: null };
  return { userId, memberships: rows, active };
});

/** For pages: redirects to sign-in or the no-membership notice instead of throwing. */
export async function requireMembership(): Promise<TenantContext & { active: MembershipRow }> {
  const ctx = await loadContext();
  if (!ctx) redirect("/auth/login");
  if (!ctx.active) {
    // A platform admin may have no business at all: send them to the console (it checks its own MFA), not a dead end.
    const access = await (await createClient()).rpc("platform_access");
    if (!access.error && parseAccess(access.data)?.adminRow === true) redirect("/admin");
    // Someone invited who has not pressed Join yet belongs on /join (it needs no membership, so this cannot loop).
    if (hasLiveInvitation((await loadMyInvitations()) ?? [])) redirect("/join");
    // Nobody to ask and nothing to join: /welcome makes a business for a confirmed sign-up, and sends anyone else to the no-access page.
    redirect("/welcome");
  }
  return ctx as TenantContext & { active: MembershipRow };
}

type Checked = TenantContext & { active: MembershipRow };

async function checked(allowed: readonly MemberRole[], stamp?: { id: string | null | undefined }): Promise<Checked> {
  const ctx = await loadContext();
  if (!ctx) throw new AuthorizationError("unauthenticated");
  if (!ctx.active) throw new AuthorizationError("no_membership");
  // Strict equality covers a stale, a missing and a forged id at once; it runs before the role check so a stale page is never "forbidden".
  if (stamp && stamp.id !== ctx.active.tenantId) throw new AuthorizationError("stale_tenant");
  if (!roleAllows(ctx.active.role, allowed)) throw new AuthorizationError("forbidden");
  return ctx as Checked;
}

/**
 * For actions and route handlers: throws AuthorizationError (mapped to 401/403). `expectedTenantId` is the business the page
 * was rendered for (its stamp). It is only COMPARED with the open business, never used to choose one, so it can narrow what
 * the cookie and RLS allow and never widen it.
 */
export function requireRole(allowed: readonly MemberRole[], expectedTenantId: string | null | undefined): Promise<Checked> {
  return checked(allowed, { id: expectedTenantId });
}

/** The same check without the page stamp: reads, and the few writes that name their own row (an allow-list test pins the files). */
export function requireRoleNoPageCheck(allowed: readonly MemberRole[]): Promise<Checked> {
  return checked(allowed);
}

/**
 * Remembers which of the signed-in user's businesses is open. The target must be one of the active memberships the
 * database returned for this user (RLS), in a tenant that is not suspended; nothing else is ever written to the cookie.
 */
export async function setActiveTenant(tenantId: string): Promise<"ok" | "unauthenticated" | "forbidden"> {
  const ctx = await loadContext();
  if (!ctx) return "unauthenticated";
  const target = pickSwitchTarget(ctx.memberships, tenantId);
  if (!target) return "forbidden";
  const c = activeTenantCookie(target.tenantId);
  (await cookies()).set(c.name, c.value, c.options);
  return "ok";
}
