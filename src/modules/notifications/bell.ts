import "server-only";
import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/modules/tenancy/context";
import type { MemberRole } from "@/modules/tenancy/model";
import { bellData, type NotificationItem } from "./queries";

const ANY: readonly MemberRole[] = ["owner", "manager", "staff"];

export type BellResult = { ok: true; unread: number; items: NotificationItem[]; timeZone: string } | { ok: false };

/**
 * What the bell shows, for the signed-in member's active business. Read by GET /api/notifications/bell, never by a
 * server action: actions run in the router's queue and are meant for changes, so a poll that is cut off (offline)
 * could hold up or replace the page. Any failure is `{ ok: false }`; the bell then keeps what it showed.
 */
export async function loadBellData(): Promise<BellResult> {
  try {
    const ctx = await requireRole(ANY);
    const supabase = await createClient();
    const lead = ctx.active.role === "owner" || ctx.active.role === "manager";
    const data = await bellData(supabase, ctx.active.tenantId, ctx.userId, lead);
    return { ok: true, ...data, timeZone: ctx.active.tenant.timezone };
  } catch {
    return { ok: false };
  }
}
