/** Pure tenancy types and rules (no I/O) so they are unit-testable. */

export const MEMBER_ROLES = ["owner", "manager", "staff"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
export type TenantStatus = "onboarding" | "active" | "suspended";

export const ACTIVE_TENANT_COOKIE = "active_tenant";

export interface TenantSummary {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  status: TenantStatus;
}

export interface MembershipRow {
  tenantId: string;
  role: MemberRole;
  tenant: TenantSummary;
}

export interface TenantContext {
  userId: string;
  memberships: MembershipRow[];
  active: MembershipRow | null;
}

/**
 * The cookie is only a preference. It selects among memberships the database already
 * returned for this user; an unknown or forged tenant id falls back to the first
 * usable membership, and suspended tenants are never selected.
 */
export function chooseActiveMembership(
  rows: readonly MembershipRow[],
  preferredTenantId: string | null,
): MembershipRow | null {
  const usable = rows.filter((r) => r.tenant.status !== "suspended");
  if (usable.length === 0) return null;
  const preferred = preferredTenantId
    ? usable.find((r) => r.tenantId === preferredTenantId)
    : undefined;
  if (preferred) return preferred;
  return [...usable].sort((a, b) => a.tenant.name.localeCompare(b.tenant.name))[0] ?? null;
}

export function roleAllows(role: MemberRole, allowed: readonly MemberRole[]): boolean {
  return allowed.includes(role);
}

/**
 * The tenant a person may switch to: one of the memberships the database returned for them (active members only,
 * through RLS) in a tenant that is not suspended. Anything else, including a forged id, answers null.
 */
export function pickSwitchTarget(rows: readonly MembershipRow[], requestedTenantId: string): MembershipRow | null {
  return rows.find((r) => r.tenantId === requestedTenantId && r.tenant.status !== "suspended") ?? null;
}

/** Memberships worth listing in the switcher (suspended tenants cannot be entered), sorted by name. */
export function switchableMemberships(rows: readonly MembershipRow[]): MembershipRow[] {
  return rows.filter((r) => r.tenant.status !== "suspended").sort((a, b) => a.tenant.name.localeCompare(b.tenant.name));
}

export const ACTIVE_TENANT_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** The one place that decides how the active-tenant cookie is written: not readable by scripts, HTTPS only, not sent cross-site. */
export function activeTenantCookie(tenantId: string) {
  return {
    name: ACTIVE_TENANT_COOKIE,
    value: tenantId,
    options: { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/", maxAge: ACTIVE_TENANT_COOKIE_MAX_AGE },
  };
}

/** What a person sees when a page left open for another business tries to save (`stale_tenant`). Nothing was saved. */
export const STALE_TENANT_TEXT = "Not saved. You switched business in another tab, so this page is out of date. Reload this page to continue.";

/** The business id a page sent with a save (the `tenantId` of its input); null when it is missing or not text, which the server refuses. */
export function sentTenantId(input: unknown): string | null {
  const v = typeof input === "object" && input !== null ? (input as { tenantId?: unknown }).tenantId : null;
  return typeof v === "string" ? v : null;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What `signup_create_business()` answered: a business to open, an invitation to accept first, or nothing for this person. */
export function parseSignupAnswer(data: unknown): { kind: "ok"; tenantId: string } | { kind: "invited" } | { kind: "refused" } {
  const a = (typeof data === "object" && data !== null ? data : {}) as { ok?: unknown; tenant_id?: unknown; error?: unknown };
  if (a.ok === true && typeof a.tenant_id === "string" && UUID_RE.test(a.tenant_id)) return { kind: "ok", tenantId: a.tenant_id };
  return a.error === "invited" ? { kind: "invited" } : { kind: "refused" };
}

/** What a tab left open after a switch in another tab shows while it updates (nothing of the other business's data). */
export const STALE_SHELL_TEXT = "You switched business in another tab. This page is updating.";

/**
 * True when a page was rendered for another business than the header around it. No header id (""), nothing to compare, is
 * never stale: the server still refuses every write for the wrong business. A page with no id of its own, under a header, is stale.
 */
export function shellIsStale(shellTenantId: string, pageTenantId: string): boolean {
  return shellTenantId !== "" && shellTenantId !== pageTenantId;
}
