import { z } from "zod";
import { formatDateTime } from "@/lib/format";

/** Pure rules for the platform admin console (no I/O): shared by the screens, the server actions and the unit tests. */

export type TenantStatus = "onboarding" | "active" | "suspended";

/** When a business was made. One business whose saved zone name the app cannot read must not take the whole console down: show UTC. */
export function createdLabel(iso: string, timeZone: string): string {
  try {
    return formatDateTime(iso, timeZone);
  } catch {
    return `${formatDateTime(iso, "UTC")} UTC`;
  }
}

/** The day a business was made, e.g. "Dec 15, 2026", in its own zone; an unreadable zone name falls back to UTC. */
export function createdDateLabel(iso: string, timeZone: string): string {
  const at = new Date(iso);
  try {
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(at) + " UTC";
  }
}

export const STATUS_LABEL: Record<TenantStatus, string> = {
  onboarding: "Setting up",
  active: "Active",
  suspended: "Suspended",
};

/** Time zones offered on the new business form. The database accepts any real zone name; these are the ones we sell into. */
export const TIMEZONE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "America/New_York", label: "Eastern" },
  { value: "America/Chicago", label: "Central" },
  { value: "America/Denver", label: "Mountain" },
  { value: "America/Phoenix", label: "Arizona" },
  { value: "America/Los_Angeles", label: "Pacific" },
  { value: "America/Anchorage", label: "Alaska" },
  { value: "Pacific/Honolulu", label: "Hawaii" },
];

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** "Alpha Services & Sons" becomes "alpha-services-sons". Only a suggestion: the person can edit it and the database checks it. */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

export function normalizeOwnerEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return v.length <= 254 && EMAIL_RE.test(v) ? v : null;
}

// ---------------------------------------------------------------- access
export type AdminAccess = "not_admin" | "no_factor" | "needs_code" | "ok";

/**
 * Where a signed-in person stands for /admin. `adminRow` and `active` come from `platform_access()` (the database is
 * the one home of the rule); `hasVerifiedTotp` from the Auth factor list. Someone with no admin row learns nothing.
 */
export function adminAccess(input: { adminRow: boolean; active: boolean; hasVerifiedTotp: boolean }): AdminAccess {
  if (!input.adminRow) return "not_admin";
  if (input.active) return "ok";
  return input.hasVerifiedTotp ? "needs_code" : "no_factor";
}

export const NOT_SET_UP = "Admin access is not set up yet. Ask the platform owner to finish your setup.";

const AccessAnswer = z.object({ admin_row: z.boolean(), active: z.boolean() });
export function parseAccess(data: unknown): { adminRow: boolean; active: boolean } | null {
  const r = AccessAnswer.safeParse(data);
  return r.success ? { adminRow: r.data.admin_row, active: r.data.active } : null;
}

// ---------------------------------------------------------------- tenants
export interface PlatformTenant {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  status: TenantStatus;
  createdAt: string;
  activeMembers: number;
  activeOwners: number;
  openInvitations: number;
  answered7d: number;
  /** Open first owner invitations of a business with no owner (the one-business read only; empty in the list). */
  firstOwnerInvitations: { id: string; email: string }[];
}

const Status = z.enum(["onboarding", "active", "suspended"]);
const TenantRow = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  timezone: z.string(),
  status: Status,
  created_at: z.string(),
  active_members: z.number(),
  active_owners: z.number(),
  open_invitations: z.number(),
  answered_7d: z.number(),
  first_owner_invitations: z.array(z.object({ id: z.uuid(), email: z.string() })).default([]),
});
type TenantRowT = z.infer<typeof TenantRow>;
const toTenant = (r: TenantRowT): PlatformTenant => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  timezone: r.timezone,
  status: r.status,
  createdAt: r.created_at,
  activeMembers: r.active_members,
  activeOwners: r.active_owners,
  openInvitations: r.open_invitations,
  answered7d: r.answered_7d,
  firstOwnerInvitations: r.first_owner_invitations,
});

const ListAnswer = z.object({ ok: z.literal(true), tenants: z.array(TenantRow) });
/** The list answer, or null for `not_found` and anything unexpected. */
export function parseTenantList(data: unknown): PlatformTenant[] | null {
  const r = ListAnswer.safeParse(data);
  return r.success ? r.data.tenants.map(toTenant) : null;
}

const GetAnswer = z.object({ ok: z.literal(true), tenant: TenantRow });
export function parseTenant(data: unknown): PlatformTenant | null {
  const r = GetAnswer.safeParse(data);
  return r.success ? toTenant(r.data.tenant) : null;
}

// ---------------------------------------------------------------- answers of the write functions
export type PlatformFailCode = "forbidden" | "invalid" | "invalid_slug" | "invalid_name" | "invalid_timezone" | "invalid_email" | "slug_taken" | "stale" | "already_invited" | "too_soon" | "own_address" | "has_owner" | "failed";

export function platformMessage(code: PlatformFailCode): string {
  switch (code) {
    case "forbidden":
      return "Your admin session has ended. Check your code again.";
    case "invalid_name":
      return "Enter the business name.";
    case "invalid_slug":
      return "Use 3 to 48 lowercase letters, numbers and hyphens, starting with a letter or number.";
    case "invalid_timezone":
      return "Pick a time zone.";
    case "invalid_email":
      return "Enter a valid email address for the first owner.";
    case "slug_taken":
      return "That short name is already in use. Pick another.";
    case "too_soon":
      return "An invitation was just sent. Try again in a minute.";
    case "already_invited":
      return "That address already has an open invitation.";
    case "own_address":
      return "You cannot invite your own address as the first owner. Use another address.";
    case "has_owner":
      return "This business already has an owner, so it cannot take a first owner.";
    case "stale":
      return "Someone changed this business while you were looking. The page now shows the latest.";
    case "invalid":
      return "That change is not possible.";
    default:
      return "That did not work. Try again.";
  }
}

const CreateAnswer = z.union([
  z.object({ ok: z.literal(true), tenant_id: z.uuid() }),
  z.object({ error: z.enum(["not_found", "invalid", "slug_taken"]), field: z.enum(["name", "slug", "timezone"]).optional() }),
]);

export type CreateTenantResult = { ok: true; tenantId: string } | { ok: false; code: PlatformFailCode };

export function parseCreateAnswer(data: unknown): CreateTenantResult {
  const r = CreateAnswer.safeParse(data);
  if (!r.success) return { ok: false, code: "failed" };
  if ("ok" in r.data) return { ok: true, tenantId: r.data.tenant_id };
  if (r.data.error === "not_found") return { ok: false, code: "forbidden" };
  if (r.data.error === "slug_taken") return { ok: false, code: "slug_taken" };
  const field = r.data.field;
  return { ok: false, code: field === "slug" ? "invalid_slug" : field === "timezone" ? "invalid_timezone" : field === "name" ? "invalid_name" : "invalid" };
}

const StatusAnswer = z.union([
  z.object({ ok: z.literal(true), status: Status, previous_status: Status }),
  z.object({ error: z.enum(["not_found", "invalid", "stale"]), status: Status.optional() }),
]);

export type SetStatusResult = { ok: true; status: TenantStatus; previousStatus: TenantStatus } | { ok: false; code: PlatformFailCode };

export function parseStatusAnswer(data: unknown): SetStatusResult {
  const r = StatusAnswer.safeParse(data);
  if (!r.success) return { ok: false, code: "failed" };
  if ("ok" in r.data) return { ok: true, status: r.data.status, previousStatus: r.data.previous_status };
  return { ok: false, code: r.data.error === "not_found" ? "forbidden" : r.data.error === "stale" ? "stale" : "invalid" };
}

/** What an invitation_create answer means to the console (the owner-only codes of the team screen do not apply). */
const RevokeAnswer = z.union([z.object({ ok: z.literal(true) }), z.object({ error: z.literal("not_found") })]);
/** `not_found` is every refusal (session ended, a team invitation, a business that has an owner, an invitation already gone): the caller says which. */
export function parseRevokeAnswer(data: unknown): "done" | "refused" | "failed" {
  const r = RevokeAnswer.safeParse(data);
  return !r.success ? "failed" : "ok" in r.data ? "done" : "refused";
}

const InviteAnswer = z.union([
  z.object({ ok: z.literal(true), invitation_id: z.uuid() }),
  z.object({ error: z.string(), invitation_id: z.uuid().optional() }),
]);
export function parseFirstOwnerAnswer(data: unknown): { ok: true; invitationId: string } | { ok: false; code: PlatformFailCode; invitationId?: string } {
  const r = InviteAnswer.safeParse(data);
  if (!r.success) return { ok: false, code: "failed" };
  if ("ok" in r.data) return { ok: true, invitationId: r.data.invitation_id };
  if (r.data.error === "not_found") return { ok: false, code: "forbidden" };
  if (r.data.error === "invalid") return { ok: false, code: "invalid_email" };
  // An open invitation from an earlier try: the caller sends that one again instead of making a new one.
  if (r.data.error === "already_invited" && r.data.invitation_id) return { ok: false, code: "already_invited", invitationId: r.data.invitation_id };
  return { ok: false, code: "invalid" };
}

/**
 * What `platform_access` said about the admin's session: `false` only when it answered and said the session is not active.
 * An error, or an answer that cannot be read, is `null` (not known): nothing said the session ended.
 */
export function sessionActiveFrom(error: unknown, data: unknown): boolean | null {
  if (error) return null;
  const access = parseAccess(data);
  return access ? access.active : null;
}

/**
 * `invitation_create` answers `not_found` for several different causes: the admin's session is no longer an admin session,
 * the address is the admin's own, or the business already has an owner. The console re-reads the session, the admin's
 * address and the business's owner count after such an answer, and this says which cause is true. "Your admin session has
 * ended" is only said when the session really has (`sessionActive` false); when that could not be read (null) the plain
 * "failed" is said. `activeOwners` is null when the business could not be read.
 */
export function explainInviteRefusal(input: { sessionActive: boolean | null; ownAddress: boolean; activeOwners: number | null }): PlatformFailCode {
  if (input.sessionActive === null) return "failed";
  if (!input.sessionActive) return "forbidden";
  if (input.activeOwners !== null && input.activeOwners > 0) return "has_owner";
  if (input.ownAddress) return "own_address";
  return "invalid";
}

/**
 * A business still "Setting up" can be marked Active (the database allows onboarding to active; today it changes the label, not access).
 * Activation will also start call routing once a real adapter is connected (src/integrations/voice-routing).
 */
export const ACTIVATE = { to: "active", verb: "Activate", confirm: "Marks the business as live. Its people keep the same access." } as const;

/** The confirm dialog text for each status change. */
export function statusChange(current: TenantStatus): { to: "suspended" | "active"; verb: "Suspend" | "Resume"; confirm: string } | null {
  if (current === "suspended") {
    return { to: "active", verb: "Resume", confirm: "The business and its people get access again. It becomes Active, even if it was still Setting up." };
  }
  return {
    to: "suspended",
    verb: "Suspend",
    confirm: "Its people lose access straight away and cannot sign in to this business until you resume it. Nothing is deleted.",
  };
}

export type TenantFilter = "all" | TenantStatus;

/** The business list narrowed by a search (name or short name, any case) and a status; the order is kept. */
export function filterTenants<T extends { name: string; slug: string; status: TenantStatus }>(rows: T[], query: string, status: TenantFilter): T[] {
  const q = query.trim().toLowerCase();
  return rows.filter(
    (r) => (status === "all" || r.status === status) && (q === "" || r.name.toLowerCase().includes(q) || r.slug.toLowerCase().includes(q)),
  );
}

export type GoLiveStep = { key: "owner" | "phone" | "published"; label: string; done: boolean; detail: string; href?: string };

/** What is left before a Setting up business can take calls. `connect` is null when the connection could not be read. */
export function goLiveSteps(
  tenant: Pick<PlatformTenant, "activeOwners" | "firstOwnerInvitations">,
  connect: { agent: { status: string; published: boolean } | null; number: string | null } | null,
): GoLiveStep[] {
  const owner = tenant.activeOwners > 0;
  const phone = connect !== null && !!connect.number && connect.agent?.status === "active";
  const published = phone && connect?.agent?.published === true;
  return [
    {
      key: "owner",
      label: "Owner has joined",
      done: owner,
      detail: owner ? "Done" : tenant.firstOwnerInvitations.length > 0 ? "Invitation sent. Waiting for the owner." : "No owner is invited yet.",
      href: "#owner",
    },
    {
      key: "phone",
      label: "Phone number connected",
      done: phone,
      detail: phone ? "Done" : connect === null ? "This could not be read. Reload the page." : "Not connected yet.",
      href: "#phone",
    },
    {
      key: "published",
      label: "Receptionist published",
      done: published,
      detail: published ? "Done" : "The owner publishes it on the Receptionist page.",
    },
  ];
}
