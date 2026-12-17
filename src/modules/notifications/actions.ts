"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { normalizePhone } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { type MemberRole, sentTenantId } from "@/modules/tenancy/model";
import { NOTIFICATION_KINDS } from "./present";

const ANY: readonly MemberRole[] = ["owner", "manager", "staff"];
const LEAD: readonly MemberRole[] = ["owner", "manager"];

const id = z.uuid();
const Kind = z.enum(NOTIFICATION_KINDS);

export type NotificationResult<T extends object = object> = ({ ok: true } & T) | { ok: false; code: string; triesLeft?: number };

type Rpc = Awaited<ReturnType<typeof createClient>>["rpc"];

/**
 * One shape for every action: Zod first, then the role check, then one RPC. The business comes from the verified
 * session; the id the page sent is only compared with it (`stale_tenant` on a mismatch), never used. No raw database error ever leaves the server.
 */
async function run<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  roles: readonly MemberRole[],
  call: (rpc: Rpc, tenantId: string, input: z.output<S>) => PromiseLike<{ data: unknown; error: unknown }>,
  map: (data: unknown) => NotificationResult,
): Promise<NotificationResult> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "invalid" };
  let tenantId: string;
  try {
    tenantId = (await requireRole(roles, sentTenantId(raw))).active.tenantId;
  } catch (e) {
    if (e instanceof AuthorizationError) return { ok: false, code: e.reason === "stale_tenant" ? "stale_tenant" : "forbidden" };
    return { ok: false, code: "failed" };
  }
  try {
    const supabase = await createClient();
    const answer = await call(supabase.rpc.bind(supabase), tenantId, parsed.data);
    if (answer.error) return { ok: false, code: "failed" };
    const result = map(answer.data);
    if (result.ok) {
      revalidatePath("/notifications");
      revalidatePath("/settings/notifications");
    }
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}

/** A function that returns jsonb: {"ok":true} or {"error":"code","tries_left":n}. */
const fromJson = (data: unknown): NotificationResult => {
  const d = (data ?? {}) as { ok?: unknown; error?: unknown; tries_left?: unknown };
  if (d.ok === true) return { ok: true };
  const triesLeft = typeof d.tries_left === "number" ? d.tries_left : undefined;
  return { ok: false, code: typeof d.error === "string" ? d.error : "failed", ...(triesLeft !== undefined ? { triesLeft } : {}) };
};
/** A function that returns true when it changed one of the person's own rows. */
const fromBool = (data: unknown): NotificationResult => (data === true ? { ok: true } : { ok: false, code: "not_found" });

// ---------------------------------------------------------------- alerts

export async function markRead(input: { tenantId: string; ids: string[] }): Promise<NotificationResult> {
  return run(
    z.object({ ids: z.array(id).min(1).max(50) }),
    input,
    ANY,
    (rpc, tenantId, v) => rpc("notification_mark_read", { p_tenant_id: tenantId, p_ids: v.ids }),
    () => ({ ok: true }),
  );
}

export async function markAllRead(input: { tenantId: string }): Promise<NotificationResult> {
  return run(
    z.object({}),
    input,
    ANY,
    (rpc, tenantId) => rpc("notification_mark_all_read", { p_tenant_id: tenantId }),
    () => ({ ok: true }),
  );
}

export async function dismissNotification(input: { tenantId: string; id: string }): Promise<NotificationResult> {
  return run(z.object({ id }), input, ANY, (rpc, tenantId, v) => rpc("notification_dismiss", { p_tenant_id: tenantId, p_id: v.id }), fromBool);
}

/** The Undo of dismiss. */
export async function restoreNotification(input: { tenantId: string; id: string }): Promise<NotificationResult> {
  return run(z.object({ id }), input, ANY, (rpc, tenantId, v) => rpc("notification_restore", { p_tenant_id: tenantId, p_id: v.id }), fromBool);
}

/** "Try again" on an owner alert that did not arrive. The database allows owners and managers, own rows only. */
export async function retryDelivery(input: { tenantId: string; deliveryId: string }): Promise<NotificationResult> {
  return run(z.object({ deliveryId: id }), input, LEAD, (rpc, tenantId, v) => rpc("notification_delivery_retry", { p_tenant_id: tenantId, p_delivery_id: v.deliveryId }), fromJson);
}

// ---------------------------------------------------------------- settings

/** One email switch for one kind. The text switch is `setTextAlerts`. */
export async function setEmailPref(input: { tenantId: string; kind: string; email: boolean }): Promise<NotificationResult> {
  return run(
    z.object({ kind: Kind, email: z.boolean() }),
    input,
    ANY,
    (rpc, tenantId, v) => rpc("notification_pref_set", { p_tenant_id: tenantId, p_kind: v.kind, p_email: v.email, p_sms: null }),
    fromJson,
  );
}

/** The "Text me about urgent calls" switch. Only the urgent kind has a text switch; email is left alone. */
export async function setTextAlerts(input: { tenantId: string; on: boolean }): Promise<NotificationResult> {
  return run(
    z.object({ on: z.boolean() }),
    input,
    LEAD,
    (rpc, tenantId, v) => rpc("notification_pref_set", { p_tenant_id: tenantId, p_kind: "urgent_call", p_email: null, p_sms: v.on }),
    fromJson,
  );
}

const Phone = z
  .string()
  .max(40)
  .transform((v, ctx) => {
    const e164 = normalizePhone(v);
    if (!e164) ctx.addIssue({ code: "custom", message: "invalid_phone" });
    return e164 as string;
  });

/** Sends a 6 digit code to the number. A number that cannot be a phone number is refused here with the same words. */
export async function startPhoneVerify(input: { tenantId: string; phone: string }): Promise<NotificationResult> {
  const parsed = z.object({ phone: Phone }).safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid_phone" };
  return run(
    z.object({ phone: z.string() }),
    { tenantId: input.tenantId, phone: parsed.data.phone },
    LEAD,
    (rpc, tenantId, v) => rpc("member_text_phone_start", { p_tenant_id: tenantId, p_phone_e164: v.phone }),
    fromJson,
  );
}

export async function confirmPhone(input: { tenantId: string; code: string }): Promise<NotificationResult> {
  return run(
    z.object({ code: z.string().trim().regex(/^[0-9]{6}$/) }),
    input,
    LEAD,
    (rpc, tenantId, v) => rpc("member_text_phone_confirm", { p_tenant_id: tenantId, p_code: v.code }),
    fromJson,
  );
}

// ---------------------------------------------------------------- push alerts (P61)

const Endpoint = z.string().min(1).max(1024);

/** Turns push on for this device in every business the person leads (the stamp only proves the page is the open business). The answer carries the device's "show who called" switch. */
export async function setPushSubscription(input: { tenantId: string; endpoint: string; p256dh: string; auth: string }): Promise<NotificationResult<{ showCaller: boolean }>> {
  const r = await run(
    z.object({ endpoint: Endpoint, p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(64) }),
    input,
    LEAD,
    (rpc, _tenantId, v) => rpc("push_subscription_set", { p_endpoint: v.endpoint, p_p256dh: v.p256dh, p_auth: v.auth }),
    (data) => {
      const d = (data ?? {}) as { ok?: unknown; error?: unknown; show_caller?: unknown };
      return d.ok === true ? { ok: true, showCaller: d.show_caller === true } : { ok: false, code: typeof d.error === "string" ? d.error : "failed" };
    },
  );
  return r as NotificationResult<{ showCaller: boolean }>;
}

/** Turns push off for this device. Any member may: it only removes the person's own rows. */
export async function removePushSubscription(input: { tenantId: string; endpoint: string }): Promise<NotificationResult> {
  return run(z.object({ endpoint: Endpoint }), input, ANY, (rpc, _tenantId, v) => rpc("push_subscription_delete", { p_endpoint: v.endpoint }), fromJson);
}

/** "Show who called on the lock screen" for this device. Off unless the person turns it on. */
export async function setPushDetail(input: { tenantId: string; endpoint: string; show: boolean }): Promise<NotificationResult> {
  return run(z.object({ endpoint: Endpoint, show: z.boolean() }), input, LEAD, (rpc, _tenantId, v) => rpc("push_subscription_detail_set", { p_endpoint: v.endpoint, p_show: v.show }), fromJson);
}
