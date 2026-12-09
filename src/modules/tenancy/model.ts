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
