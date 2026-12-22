import { z } from "zod";
import { MEMBER_ROLES, type MemberRole, STALE_TENANT_TEXT, UUID_RE } from "@/modules/tenancy/model";

/** Pure rules for the team screens (no I/O), shared by the screens, the server actions and the unit tests. */

export const ROLE_OPTIONS: readonly { value: MemberRole; label: string; line: string }[] = [
  { value: "owner", label: "Owner", line: "Owner: everything, including the team, business settings and pausing the receptionist." },
  { value: "manager", label: "Manager", line: "Manager: calls, customers and visits, pausing the receptionist, and reading settings. Cannot change the team." },
  { value: "staff", label: "Staff", line: "Staff: calls, customers and visits. No settings." },
];

export function roleLabel(role: MemberRole): string {
  return ROLE_OPTIONS.find((r) => r.value === role)?.label ?? role;
}

/** "an owner", "a manager", "a staff member": the role as a person says it after "join as". */
export function roleWithArticle(role: MemberRole): string {
  return role === "owner" ? "an owner" : role === "staff" ? "a staff member" : `a ${roleLabel(role).toLowerCase()}`;
}

export type SendState = "sent" | "failed" | "unknown" | "sending" | "not_sent";
export type SendErrorCode = "send_failed" | "rate_limited" | "not_configured" | "invalid_address" | "payment_required";

export interface TeamMember {
  userId: string;
  name: string;
  email: string;
  role: MemberRole;
  active: boolean;
  isMe: boolean;
}

export interface TeamInvitation {
  id: string;
  email: string;
  role: MemberRole;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
  lastSentAt: string | null;
  sendCount: number;
  sendState: SendState;
  sendError: SendErrorCode | null;
}

export interface Roster {
  members: TeamMember[];
  invitations: TeamInvitation[];
}

const Role = z.enum(MEMBER_ROLES);

const RosterAnswer = z.object({
  members: z.array(
    z.object({ user_id: z.string(), name: z.string(), email: z.string(), role: Role, active: z.boolean(), is_me: z.boolean() }),
  ),
  invitations: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      role: Role,
      created_at: z.string(),
      expires_at: z.string(),
      expired: z.boolean(),
      last_sent_at: z.string().nullable(),
      send_count: z.number(),
      send_state: z.enum(["sent", "failed", "unknown", "sending", "not_sent"]),
      send_error: z.enum(["send_failed", "rate_limited", "not_configured", "invalid_address"]).nullable(),
    }),
  ),
});

/** What `team_roster` answers, or null for `not_found` and anything unexpected (the screen never learns which). */
export function parseRoster(data: unknown): Roster | null {
  const r = RosterAnswer.safeParse(data);
  if (!r.success) return null;
  return {
    members: r.data.members.map((m) => ({ userId: m.user_id, name: m.name, email: m.email, role: m.role, active: m.active, isMe: m.is_me })),
    invitations: r.data.invitations.map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      createdAt: i.created_at,
      expiresAt: i.expires_at,
      expired: i.expired,
      lastSentAt: i.last_sent_at,
      sendCount: i.send_count,
      sendState: i.send_state,
      sendError: i.send_error,
    })),
  };
}

/** The last active owner, if there is exactly one: the screen disables the actions the database would refuse. */
export function soleOwnerId(members: readonly TeamMember[]): string | null {
  const owners = members.filter((m) => m.active && m.role === "owner");
  return owners.length === 1 ? (owners[0]?.userId ?? null) : null;
}

/**
 * What the remove confirmation says. `bookable`: the person has an active staff row, which removing their access
 * leaves alone (losing the app does not mean they stopped working there, and visits may be booked for them).
 */
export function removeNotice(m: Pick<TeamMember, "name" | "isMe">, bookable: boolean): string {
  if (m.isMe) {
    const self = "You lose access to this business right away, and you cannot undo this yourself. Another owner would have to invite you again.";
    return bookable ? `${self} You can still be booked for visits until another owner makes you inactive in Scheduling.` : self;
  }
  const other = `${m.name.split(" ")[0] || m.name} loses access to this business right away. Their past work stays. You can invite them again, or press Undo straight after.`;
  return bookable ? `${other} They can still be booked for visits until you make them inactive in Scheduling.` : other;
}

// ---------------------------------------------------------------- answers of the write functions
export type TeamFailCode =
  | "forbidden"
  | "stale_tenant"
  | "invalid"
  | "already_member"
  | "already_invited"
  | "too_many"
  | "last_owner"
  | "stale"
  | "invite_closed"
  | "member_gone"
  | "expired"
  | "too_soon"
  | "payment_required"
  | "failed";

/** An unpaid self-created business: the invitation is saved and nothing is sent. After payment the owner presses Resend. */
export const INVITES_UNPAID_TEXT = "You can send invites once you've paid at Go live.";

export function teamMessage(code: TeamFailCode): string {
  switch (code) {
    case "stale_tenant":
      return STALE_TENANT_TEXT;
    case "forbidden":
      return "Only an owner can change the team.";
    case "invalid":
      return "Enter a valid email address.";
    case "already_member":
      return "That person is already on your team.";
    case "already_invited":
      return "That address already has an open invitation. Resend it from the list below.";
    case "too_many":
      return "You have 50 open invitations. Cancel some before inviting more.";
    case "last_owner":
      return "Your business needs at least one owner. Make someone else an owner first.";
    case "stale":
      return "Someone changed this person while you were looking. The list now shows the latest.";
    case "invite_closed":
      return "This invitation is no longer open. The list now shows the latest.";
    case "member_gone":
      return "This person is no longer on the team, or your own access changed. The list now shows the latest.";
    case "expired":
      return "This invitation has run out. Ask the owner to invite you again.";
    case "too_soon":
      return "An email was just sent. Wait two minutes before sending another.";
    case "payment_required":
      return INVITES_UNPAID_TEXT;
    default:
      return "That did not work. Try again.";
  }
}

export type InviteResult =
  | { ok: true; invitationId: string; sendState: SendState; sendError: SendErrorCode | null }
  | { ok: false; code: TeamFailCode };

export const INVITE_SAVED = "Invite saved.";

/**
 * Hosted Supabase Auth allows one sign-in email per address per 60 seconds (default; see docs/09 "S6 hosting configuration").
 * The owner's Resend gap must stay above it, or a Resend inside it fails for an address with an account and works for a
 * new one, and the owner would learn which is which. The database enforces the same floor.
 */
export const AUTH_MIN_INTERVAL_SECONDS = 60;
export const RESEND_GAP_SECONDS = 90;
/** The public "Send me a new link": one send per 10 minutes, and 5 over the life of the invitation. */
export const PUBLIC_LINK_GAP_SECONDS = 600;
export const PUBLIC_LINK_MAX_SENDS = 5;

/** The line under "Invite saved": what the recorded send state says, in plain words. */
export function sendStateText(state: SendState, error: SendErrorCode | null): string {
  if (error === "payment_required") return INVITES_UNPAID_TEXT;
  switch (state) {
    case "sent":
      return "Email sent.";
    case "sending":
      return "Sending the email.";
    case "not_sent":
      return "The email has not been sent yet.";
    case "unknown":
      return "We are not sure the email went out.";
    default:
      // A provider limit reads exactly like any other failure: how the provider answers must not tell an owner whether
      // an address already has an account.
      return error === "invalid_address"
        ? "The email did not send. Check the address."
        : error === "not_configured"
          ? "The email did not send because email is not set up yet."
          : "The email did not send. Resend.";
  }
}

const CreateAnswer = z.union([
  z.object({ ok: z.literal(true), invitation_id: z.string() }),
  z.object({ error: z.enum(["not_found", "invalid", "already_member", "already_invited", "too_many"]) }),
]);

export function parseCreateAnswer(data: unknown): { ok: true; invitationId: string } | { ok: false; code: TeamFailCode } {
  const a = CreateAnswer.safeParse(data);
  if (!a.success) return { ok: false, code: "failed" };
  if ("ok" in a.data) return { ok: true, invitationId: a.data.invitation_id };
  return { ok: false, code: a.data.error === "not_found" ? "forbidden" : a.data.error };
}

const SetRoleAnswer = z.union([
  z.object({ ok: z.literal(true), changed: z.boolean(), previous_role: Role }),
  z.object({ error: z.enum(["not_found", "stale", "last_owner"]), role: Role.optional() }),
]);

export type SetRoleResult =
  | { ok: true; changed: boolean; previousRole: MemberRole }
  | { ok: false; code: TeamFailCode };

export function parseSetRoleAnswer(data: unknown): SetRoleResult {
  const a = SetRoleAnswer.safeParse(data);
  if (!a.success) return { ok: false, code: "failed" };
  if ("ok" in a.data) return { ok: true, changed: a.data.changed, previousRole: a.data.previous_role };
  return { ok: false, code: a.data.error === "not_found" ? "forbidden" : a.data.error };
}

const RemoveAnswer = z.union([
  z.object({ ok: z.literal(true), role: Role }),
  z.object({ error: z.enum(["not_found", "last_owner"]) }),
]);

export type RemoveResult = { ok: true; role: MemberRole } | { ok: false; code: TeamFailCode };

export function parseRemoveAnswer(data: unknown): RemoveResult {
  const a = RemoveAnswer.safeParse(data);
  if (!a.success) return { ok: false, code: "failed" };
  if ("ok" in a.data) return { ok: true, role: a.data.role };
  return { ok: false, code: a.data.error === "not_found" ? "forbidden" : a.data.error };
}

const SimpleAnswer = z.union([z.object({ ok: z.literal(true) }), z.object({ error: z.enum(["not_found", "stale", "expired"]) })]);

/** For cancel, restore and accept: ok, or a code. `not_found` is shown as "forbidden". */
export function parseSimpleAnswer(data: unknown): { ok: true } | { ok: false; code: TeamFailCode } {
  const a = SimpleAnswer.safeParse(data);
  if (!a.success) return { ok: false, code: "failed" };
  if ("ok" in a.data) return { ok: true };
  return { ok: false, code: a.data.error === "not_found" ? "forbidden" : a.data.error };
}

const AcceptAnswer = z.union([
  z.object({ ok: z.literal(true), tenant_id: z.uuid(), role: Role }),
  z.object({ error: z.enum(["not_found", "expired"]) }),
]);

export type AcceptResult = { ok: true; tenantId: string; role: MemberRole } | { ok: false; code: "not_found" | "expired" | "failed" };

export function parseAcceptAnswer(data: unknown): AcceptResult {
  const a = AcceptAnswer.safeParse(data);
  if (!a.success) return { ok: false, code: "failed" };
  if ("ok" in a.data) return { ok: true, tenantId: a.data.tenant_id, role: a.data.role };
  return { ok: false, code: a.data.error };
}

export interface MyInvitation {
  id: string;
  tenantName: string;
  timezone: string;
  role: MemberRole;
  expiresAt: string;
  expired: boolean;
}

const MyInvitations = z.array(
  z.object({ id: z.string(), tenant_name: z.string(), timezone: z.string(), role: Role, expires_at: z.string(), expired: z.boolean() }),
);

/** True when at least one invitation can still be accepted: the person belongs on /join, not on the no-access page. */
export function hasLiveInvitation(list: readonly MyInvitation[]): boolean {
  return list.some((i) => !i.expired);
}

export function parseMyInvitations(data: unknown): MyInvitation[] {
  const a = MyInvitations.safeParse(data);
  if (!a.success) return [];
  return a.data.map((i) => ({ id: i.id, tenantName: i.tenant_name, timezone: i.timezone, role: i.role, expiresAt: i.expires_at, expired: i.expired }));
}

// ---------------------------------------------------------------- the send target answer (service function)
const TargetAnswer = z.union([
  z.object({ ok: z.literal(true), email: z.string(), account_confirmed: z.boolean() }),
  z.object({ error: z.enum(["not_found", "too_soon", "payment_required"]) }),
]);

export type SendTarget =
  | { ok: true; email: string; accountConfirmed: boolean }
  | { ok: false; code: "not_found" | "too_soon" | "payment_required" | "failed" };

export function parseSendTarget(data: unknown): SendTarget {
  const a = TargetAnswer.safeParse(data);
  if (!a.success) return { ok: false, code: "failed" };
  if ("ok" in a.data) return { ok: true, email: a.data.email, accountConfirmed: a.data.account_confirmed };
  return { ok: false, code: a.data.error };
}

// ---------------------------------------------------------------- address and link
const SIMPLE_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** The address as the database stores it: trimmed and lowercased. Null when it is not shaped like an address. */
export function normalizeEmail(input: string | null | undefined): string | null {
  const v = (input ?? "").trim().toLowerCase();
  return v.length >= 3 && v.length <= 254 && SIMPLE_EMAIL.test(v) ? v : null;
}

/**
 * Where the email link comes back to: the app's confirm route, then /join, carrying the invitation id so an expired link
 * can ask for a new one. The id is not a secret and opens nothing by itself.
 */
export function inviteRedirectTo(baseUrl: string, invitationId: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/auth/confirm?next=${encodeURIComponent("/join")}&inv=${encodeURIComponent(invitationId)}`;
}

export { UUID_RE };
