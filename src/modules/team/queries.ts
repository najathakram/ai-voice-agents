import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/server/supabase-admin";
import { formatDateTime } from "@/lib/format";
import { UUID_RE, parseMyInvitations, parseRoster, type MyInvitation, type Roster, type TeamInvitation } from "./model";

export interface InvitationView extends TeamInvitation {
  /** "Dec 18, 9:00 AM" in the business time zone, formatted on the server. */
  expiresLabel: string;
  sentLabel: string | null;
}

export interface RosterView {
  members: Roster["members"];
  invitations: InvitationView[];
}

/** The roster through the signed-in person's own client. Null when it cannot be read (not an owner or manager, or an error). */
export async function loadRoster(tenantId: string, timeZone: string): Promise<RosterView | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("team_roster", { p_tenant_id: tenantId });
  if (error) return null;
  const roster = parseRoster(data);
  if (!roster) return null;
  return {
    members: roster.members,
    invitations: roster.invitations.map((i) => ({
      ...i,
      expiresLabel: formatDateTime(i.expiresAt, timeZone),
      sentLabel: i.lastSentAt ? formatDateTime(i.lastSentAt, timeZone) : null,
    })),
  };
}

/**
 * The account ids of this business's active people in Scheduling (RLS: the signed-in person's own client). Only used to
 * add a sentence to the remove confirmation, so a failed read claims nothing.
 */
export async function loadBookableUserIds(tenantId: string): Promise<string[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("staff").select("user_id").eq("tenant_id", tenantId).eq("active", true).not("user_id", "is", null);
  return error ? [] : (data ?? []).map((r) => String(r.user_id));
}

export interface MyInvitationView extends MyInvitation {
  expiresLabel: string;
}

/** The open invitations for the signed-in person's verified address (what /join lists). */
export async function loadMyInvitations(): Promise<MyInvitationView[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_open_invitations");
  if (error) return null;
  return parseMyInvitations(data).map((i) => ({ ...i, expiresLabel: formatDateTime(i.expiresAt, i.timezone) }));
}

/** True when invitations from this business wait for its first payment (the same gate as the send). A failed read says no, so nothing false is claimed. Owners only. */
export async function invitesHeld(tenantId: string): Promise<boolean> {
  if (!UUID_RE.test(tenantId)) return false;
  try {
    const { data, error } = await createServiceClient().rpc("tenant_may_spend_service", { p_tenant: tenantId });
    return !error && data === false;
  } catch {
    return false;
  }
}

/** Whether the invitation named on an expired-link page is still open, so the page can offer a new link. Service read, boolean only. */
export async function invitationIsOpen(invitationId: string): Promise<boolean> {
  if (!UUID_RE.test(invitationId)) return false;
  try {
    const { data, error } = await createServiceClient().rpc("invitation_is_open_service", { p_invitation_id: invitationId });
    return !error && data === true;
  } catch {
    return false;
  }
}
