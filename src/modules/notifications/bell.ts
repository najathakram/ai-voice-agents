import "server-only";
import { createClient } from "@/lib/supabase/server";
import { AuthorizationError, requireRoleNoPageCheck } from "@/modules/tenancy/context";
import type { MemberRole } from "@/modules/tenancy/model";
import { bellData, type NotificationItem } from "./queries";

const ANY: readonly MemberRole[] = ["owner", "manager", "staff"];

export type BellResult = { ok: true; unread: number; items: NotificationItem[]; timeZone: string; tenantId: string } | { ok: false };

/** The route's answer: the status and a body that holds data only on 200. */
export type BellAnswer = { status: 200; body: Extract<BellResult, { ok: true }> } | { status: 403 | 500; body: { ok: false } };

/**
 * What the bell shows, for the signed-in member's active business (its id goes in the answer: the bell sits outside any page, so its saves send that id). Read by GET /api/notifications/bell, never by a
 * server action: actions run in the router's queue and are meant for changes, so a poll that is cut off (offline)
 * could hold up or replace the page.
 * No session, no active membership or a role outside ANY is 403; any other failure (a lookup that failed) is 500, so an
 * outage never looks like a permissions problem. Neither carries data. The bell keeps what it showed either way.
 */
export async function loadBellData(): Promise<BellAnswer> {
  try {
    const ctx = await requireRoleNoPageCheck(ANY);
    const supabase = await createClient();
    const lead = ctx.active.role === "owner" || ctx.active.role === "manager";
    const data = await bellData(supabase, ctx.active.tenantId, ctx.userId, lead);
    return { status: 200, body: { ok: true, ...data, timeZone: ctx.active.tenant.timezone, tenantId: ctx.active.tenantId } };
  } catch (err) {
    return { status: err instanceof AuthorizationError ? 403 : 500, body: { ok: false } };
  }
}
