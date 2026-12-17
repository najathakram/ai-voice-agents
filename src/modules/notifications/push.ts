import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendNotification } from "web-push";
import { formatPhone } from "@/lib/format";
import { CALL_ALERT_LINE, KIND_INFO, URGENT_REASON_TEXT, callAlertReason, type NotificationKind, type UrgentReasonCode } from "./present";
import { vapidFrom, type Vapid } from "./vapid";

/**
 * Web push sender (P61, decision 2026-12-16). One call per claimed `push` delivery: read the person's devices in that
 * business, send each one a small JSON payload, decide the outcome. The lock screen shows the alert line and the business
 * name; a device whose owner turned on "Show who called on the lock screen" also gets the caller and the reason (same
 * send, per device). The payload is built here at send time from live rows. Nothing is logged and no error is kept
 * beyond its status code: a push error carries the endpoint, which is a bearer capability.
 */

/** The same list as private.notifications_push_row in 20261216200000_p61_push.sql. */
export const PUSH_KINDS: readonly NotificationKind[] = ["urgent_call", "call_needs_you", "visit_booked"];
/** Also the claim's 1 hour `too_late` for a push row (SQL). A phone that was off gets nothing older than this. */
export const PUSH_TTL_SECONDS = 3600;
const PUSH_TIMEOUT_MS = 10_000;

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}
export interface PushSendOptions {
  ttl: number;
  urgency: "normal" | "high";
  topic: string;
  vapid: Vapid;
  timeoutMs: number;
}
/** Resolves on 2xx. Rejects with an error that may carry `statusCode`. */
export type PushSender = (target: PushTarget, body: string, options: PushSendOptions) => Promise<void>;
export interface PushDeps {
  /** Null while no valid key or subject is set: push rows then wait `not_set_up`. */
  vapid: Vapid | null;
  send: PushSender;
}

const realSend: PushSender = async (t, body, o) => {
  // `timeout` is web-push 4.0.0's socket timeout (checked in its source); the race in sendPush is the hard cap.
  await sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, body, {
    TTL: o.ttl,
    urgency: o.urgency,
    topic: o.topic,
    timeout: o.timeoutMs,
    vapidDetails: o.vapid,
  });
};

/** Never throws: a bad key leaves `vapid` null. */
export function defaultPushDeps(env: { VAPID_PRIVATE_KEY?: string; APP_BASE_URL?: string }): PushDeps {
  return { vapid: vapidFrom(env.VAPID_PRIVATE_KEY, env.APP_BASE_URL), send: realSend };
}

export interface PushAlert {
  tenantId: string;
  userId: string;
  notificationId: string;
  tenantName: string;
  kind: NotificationKind;
  /** Where a tap goes (the same link as the email); null opens the app. */
  url: string | null;
  event: { subject_type: string; subject_id: string | null; phone_e164: string | null; reason: string | null };
}
export type PushResult = { outcome: "sent" | "retryable" | "rejected" | "skipped"; code: string | null };

type Device = PushTarget & { show_caller: boolean };

/** "(555) 010-0123: gas smell reported", or null. Any read error gives null: the plain body goes, never a retry that could leak. */
async function callerLine(db: SupabaseClient, a: PushAlert): Promise<string | null> {
  let number = a.event.phone_e164;
  let withheld = false;
  let name: string | null = null;
  let reason: string | null = a.kind === "urgent_call" && a.event.reason ? URGENT_REASON_TEXT[a.event.reason as UrgentReasonCode] ?? null : null;
  if (a.event.subject_type === "call" && a.event.subject_id) {
    const res = await db
      .from("calls")
      .select("caller_e164, caller_withheld, contact_id, status, disposition, follow_up_status")
      .eq("tenant_id", a.tenantId)
      .eq("id", a.event.subject_id)
      .maybeSingle();
    if (res.error) return null;
    const c = res.data;
    if (c) {
      number ??= (c.caller_e164 as string | null) ?? null;
      withheld = Boolean(c.caller_withheld);
      if (c.contact_id) {
        const who = await db.from("contacts").select("name").eq("tenant_id", a.tenantId).eq("id", c.contact_id as string).maybeSingle();
        name = who.error ? null : ((who.data?.name as string | null) ?? null);
      }
      if (a.kind === "call_needs_you") {
        const why = callAlertReason({ status: c.status as string, disposition: c.disposition as string, followUpStatus: c.follow_up_status as string });
        reason = why ? CALL_ALERT_LINE[why] : null;
      }
    }
  }
  const who = name ?? (number || withheld ? formatPhone(number, withheld) : null);
  return [who, reason].filter(Boolean).join(": ") || null;
}

const statusOf = (e: unknown): number | null => {
  const s = (e as { statusCode?: unknown } | null)?.statusCode;
  return typeof s === "number" ? s : null;
};

/** One status per device: 2xx as is, an error as its status code, otherwise "network" or "timeout". */
async function sendOne(deps: PushDeps & { vapid: Vapid }, a: PushAlert, d: Device, body: string, timeoutMs: number): Promise<number | "network" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const sent = deps
      .send(d, body, { ttl: PUSH_TTL_SECONDS, urgency: a.kind === "urgent_call" ? "high" : "normal", topic: a.notificationId.replaceAll("-", ""), vapid: deps.vapid, timeoutMs })
      .then(() => 201 as const);
    sent.catch(() => {}); // a late rejection after the race is already decided
    return await Promise.race([sent, timeout]);
  } catch (e) {
    return statusOf(e) ?? "network";
  } finally {
    clearTimeout(timer);
  }
}

/** Sends one alert to every device the person has in that business and decides the delivery's outcome. */
export async function sendPush(db: SupabaseClient, a: PushAlert, deps: PushDeps & { vapid: Vapid }): Promise<PushResult> {
  const res = await db.from("push_subscriptions").select("endpoint, p256dh, auth, show_caller").eq("tenant_id", a.tenantId).eq("user_id", a.userId);
  if (res.error) return { outcome: "retryable", code: "lookup_failed" };
  const devices = (res.data ?? []) as Device[];
  if (devices.length === 0) return { outcome: "skipped", code: "no_device" };

  const base = { title: KIND_INFO[a.kind].line, body: a.tenantName, tag: a.notificationId, url: a.url };
  const plain = JSON.stringify(base);
  const line = devices.some((d) => d.show_caller) ? await callerLine(db, a) : null;
  const detailed = line ? JSON.stringify({ ...base, body: `${a.tenantName}\n${line}` }) : plain;

  const statuses = await Promise.all(devices.map((d) => sendOne(deps, a, d, d.show_caller ? detailed : plain, PUSH_TIMEOUT_MS)));

  // Only a push service that says the endpoint is gone removes it (L-048); every other answer keeps the row.
  const gone = devices.filter((_, i) => statuses[i] === 404 || statuses[i] === 410);
  for (const d of gone) await db.from("push_subscriptions").delete().eq("endpoint", d.endpoint);

  if (statuses.some((s) => typeof s === "number" && s >= 200 && s < 300)) return { outcome: "sent", code: null };
  const left = statuses.filter((s) => s !== 404 && s !== 410);
  if (left.length === 0) return { outcome: "skipped", code: "no_device" };
  const pressure = left.find((s) => s === "network" || s === "timeout" || s === 429 || (typeof s === "number" && s >= 500));
  if (pressure !== undefined) return { outcome: "retryable", code: pressure === "network" ? "push_network" : pressure === "timeout" ? "push_timeout" : `push_${pressure}` };
  return { outcome: "rejected", code: `push_${left[0]}` };
}
