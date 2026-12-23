import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { createResendEmail } from "@/integrations/email/resend";
import type { EmailProvider, EmailResult } from "@/integrations/email/provider";
import { getConfig } from "@/server/config";
import { createServiceClient } from "@/server/supabase-admin";
import { ClaimedTextRowSchema, defaultSendDeps, defaultSmsProvider, jobOptions, sendOwnerDelivery, type SendDeps } from "@/modules/texts/send";
import { callAlertReason, type CallAlertReason } from "./present";
import { PUSH_KINDS, defaultPushDeps, sendPush, type PushDeps } from "./push";
import { renderEmail } from "./templates";
import { isNotificationKind, type NotificationKind } from "./types";

/**
 * The delivery worker for owner alerts (S4 brief P1 plus decision S4). It claims waiting deliveries (skip locked; when a
 * lease runs out SQL puts an email or push row back to `waiting` while tries are left, and turns a text into `unknown`), then:
 *  - `email` rows go to the email provider, with the delivery id as the idempotency key;
 *  - `sms` rows go to `sendOwnerDelivery`, which runs the single gate in front of Twilio;
 *  - `push` rows go to web push (push.ts). The claim names the channels this build can send, so an older build, which
 *    names none, never claims a push row.
 *
 * Honest by construction: with no key the delivery is reported `not_configured` (SQL puts it back to `waiting`, reason
 * `email_not_set_up`, and gives the attempt back); it is never marked sent. The claim is exclusive, and an email sent again
 * carries the same provider key (the delivery id), so it arrives once. Waits between tries (1, 5, 30 minutes, 2 hours for
 * email) are decided in SQL when the outcome is `retryable`.
 *
 * SQL used (B1, header of 20261212020100_notifications.sql): `notification_deliveries_claim_service(p_limit)` returning
 * the delivery rows, and `notification_delivery_finish_service(p_delivery_id, p_outcome, p_code, p_message_id)` with
 * outcome sent | retryable | rejected | not_configured | skipped | unknown. The email address comes from the member's
 * sign-in (service role, `auth.admin.getUserById`); the alert's kind, subject and number from `notification_events`.
 */

const DeliveryRow = ClaimedTextRowSchema.extend({
  user_id: z.string(),
  notification_id: z.string().nullish(),
  kind: z.enum(["alert", "verify_code"]),
  channel: z.enum(["email", "sms", "push"]),
});
type DeliveryRow = z.infer<typeof DeliveryRow>;

export interface DeliverDeps {
  email: EmailProvider;
  push: PushDeps;
  appBaseUrl: string | null;
  send: SendDeps;
}

export interface DeliveryBatchResult {
  claimed: number;
  emailSent: number;
  emailRetry: number;
  emailFailed: number;
  emailWaiting: number;
  texts: number;
  push: number;
  errors: number;
}

async function finish(db: SupabaseClient, id: string, outcome: "sent" | "retryable" | "rejected" | "not_configured" | "skipped" | "unknown", code: string | null, messageId: string | null): Promise<void> {
  const { data, error } = await db.rpc("notification_delivery_finish_service", {
    p_delivery_id: id,
    p_outcome: outcome,
    p_code: code,
    p_message_id: messageId,
  });
  if (error || (data as { error?: unknown } | null)?.error) throw new Error("delivery_finish_failed");
}

export function emailLink(appBaseUrl: string | null, event: { kind: string; subject_type: string; subject_id: string | null }): string | null {
  if (!appBaseUrl) return null;
  const base = appBaseUrl.replace(/\/+$/, "");
  if (event.subject_type === "call" && event.subject_id) return `${base}/calls/${event.subject_id}`;
  return event.kind === "urgent_call" ? `${base}/` : `${base}/notifications`;
}

type AlertEvent = { kind: unknown; subject_type: unknown; subject_id: unknown; phone_e164: unknown; reason: unknown };

/** The alert's event and its business, for the email and the push. A failed read is "failed": the caller retries. */
async function readAlert(db: SupabaseClient, row: DeliveryRow): Promise<"failed" | { event: AlertEvent | null; tenant: { name: unknown } | null }> {
  const noteRes = await db.from("notifications").select("event_id").eq("tenant_id", row.tenant_id).eq("id", row.notification_id).maybeSingle();
  if (noteRes.error) return "failed";
  let event: AlertEvent | null = null;
  if (noteRes.data) {
    const eventRes = await db.from("notification_events").select("kind, subject_type, subject_id, phone_e164, reason").eq("tenant_id", row.tenant_id).eq("id", noteRes.data.event_id as string).maybeSingle();
    if (eventRes.error) return "failed";
    event = eventRes.data;
  }
  const tenantRes = await db.from("tenants").select("name").eq("id", row.tenant_id).maybeSingle();
  if (tenantRes.error) return "failed";
  return { event, tenant: tenantRes.data };
}

async function deliverEmail(db: SupabaseClient, row: DeliveryRow, deps: DeliverDeps, out: DeliveryBatchResult): Promise<void> {
  if (row.kind !== "alert" || !row.notification_id) {
    await finish(db, row.id, "skipped", "not_allowed", null);
    return;
  }
  if (!deps.email.configured()) {
    await finish(db, row.id, "not_configured", null, null);
    out.emailWaiting += 1;
    return;
  }
  const lookupFailed = async () => {
    // A failed read is transient: SQL schedules the retry and the delivery id keeps a resend safe.
    await finish(db, row.id, "retryable", "lookup_failed", null);
    out.emailRetry += 1;
  };
  const read = await readAlert(db, row);
  if (read === "failed") return lookupFailed();
  const { event, tenant } = read;
  let userRes: Awaited<ReturnType<typeof db.auth.admin.getUserById>>;
  try {
    userRes = await db.auth.admin.getUserById(row.user_id);
  } catch {
    return lookupFailed();
  }
  if (userRes.error && !/not.?found/i.test(userRes.error.message ?? "") && userRes.error.status !== 404) return lookupFailed();
  const to = userRes.data?.user?.email ?? null;
  if (!event || !tenant || !isNotificationKind(event.kind as string)) {
    await finish(db, row.id, "skipped", "not_allowed", null);
    return;
  }
  if (!to) {
    await finish(db, row.id, "rejected", "no_address", null);
    out.emailFailed += 1;
    return;
  }
  const kind = event.kind as Parameters<typeof renderEmail>[0];
  let callReason: CallAlertReason | null = null;
  if (kind === "call_needs_you" && event.subject_type === "call" && event.subject_id) {
    const callRes = await db.from("calls").select("status, disposition, follow_up_status").eq("tenant_id", row.tenant_id).eq("id", event.subject_id as string).maybeSingle();
    if (callRes.error) return lookupFailed();
    if (callRes.data) callReason = callAlertReason({ status: callRes.data.status as string, disposition: callRes.data.disposition as string, followUpStatus: callRes.data.follow_up_status as string });
  }
  const mail = renderEmail(kind, {
    businessName: tenant.name as string,
    link: emailLink(deps.appBaseUrl, { kind, subject_type: event.subject_type as string, subject_id: (event.subject_id as string | null) ?? null }),
    callbackE164: (event.phone_e164 as string | null) ?? null,
    callReason,
  });
  // A provider that throws must not leave the row `sending` until its lease runs out; the delivery id keeps a resend safe.
  const result = await deps.email.send({ to, ...mail, idempotencyKey: row.id }).catch((): EmailResult => ({ kind: "retryable", code: "send_failed" }));
  switch (result.kind) {
    case "sent":
      await finish(db, row.id, "sent", null, result.providerMessageId);
      out.emailSent += 1;
      return;
    case "retryable":
      await finish(db, row.id, "retryable", result.code, null);
      out.emailRetry += 1;
      return;
    case "rejected":
      // 409 same key, other words: an earlier try used this key, so it may have arrived.
      await finish(db, row.id, result.code === "invalid_idempotent_request" ? "unknown" : "rejected", result.code, null);
      out.emailFailed += 1;
      return;
    case "not_configured":
      await finish(db, row.id, "not_configured", null, null);
      out.emailWaiting += 1;
      return;
  }
}

async function deliverPush(db: SupabaseClient, row: DeliveryRow, deps: DeliverDeps, out: DeliveryBatchResult): Promise<void> {
  if (row.kind !== "alert" || !row.notification_id) {
    await finish(db, row.id, "skipped", "not_allowed", null);
    return;
  }
  // No valid key or subject: SQL puts the row back to waiting (not_set_up) and gives the attempt back.
  if (!deps.push.vapid) {
    await finish(db, row.id, "not_configured", null, null);
    return;
  }
  const read = await readAlert(db, row);
  if (read === "failed") {
    await finish(db, row.id, "retryable", "lookup_failed", null);
    return;
  }
  const { event, tenant } = read;
  if (!event || !tenant || !PUSH_KINDS.includes(event.kind as NotificationKind)) {
    await finish(db, row.id, "skipped", "not_allowed", null);
    return;
  }
  const kind = event.kind as NotificationKind;
  const subject_id = (event.subject_id as string | null) ?? null;
  const result = await sendPush(
    db,
    {
      tenantId: row.tenant_id,
      userId: row.user_id,
      notificationId: row.notification_id,
      tenantName: tenant.name as string,
      kind,
      url: emailLink(deps.appBaseUrl, { kind, subject_type: event.subject_type as string, subject_id }),
      event: { subject_type: event.subject_type as string, subject_id, phone_e164: (event.phone_e164 as string | null) ?? null, reason: (event.reason as string | null) ?? null },
    },
    { ...deps.push, vapid: deps.push.vapid },
  );
  await finish(db, row.id, result.outcome, result.code, null);
  out.push += 1;
}

export async function defaultDeliverDeps(db: SupabaseClient): Promise<DeliverDeps> {
  const env = await getConfig();
  return {
    email: createResendEmail({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM }),
    push: defaultPushDeps(env),
    appBaseUrl: env.APP_BASE_URL ?? null,
    send: defaultSendDeps(db, await defaultSmsProvider()),
  };
}

/** One bounded worker run. Safe to run concurrently with itself. */
export async function deliverNotificationsBatch(
  options: { limit?: number } = {},
  db: SupabaseClient = createServiceClient(),
  deps?: DeliverDeps,
): Promise<DeliveryBatchResult> {
  deps ??= await defaultDeliverDeps(db);
  // Read before the claim: a failed settings read must not leave claimed rows `sending`.
  const opts = await jobOptions();
  const { data, error } = await db.rpc("notification_deliveries_claim_service", { p_limit: options.limit ?? 20, p_channels: ["email", "sms", "push"] });
  if (error) throw new Error("delivery_claim_failed");
  const parsed = z.array(DeliveryRow.passthrough()).safeParse(data ?? []);
  if (!parsed.success) throw new Error("delivery_claim_shape");

  const out: DeliveryBatchResult = { claimed: parsed.data.length, emailSent: 0, emailRetry: 0, emailFailed: 0, emailWaiting: 0, texts: 0, push: 0, errors: 0 };
  for (const row of parsed.data) {
    try {
      if (row.channel === "sms") {
        await sendOwnerDelivery(db, row, deps.send, opts);
        out.texts += 1;
      } else if (row.channel === "push") {
        await deliverPush(db, row, deps, out);
      } else {
        await deliverEmail(db, row, deps, out);
      }
    } catch {
      // The row stays `sending`; when the lease runs out SQL sends an email or push again (same key, same topic) and turns a text into `unknown`.
      out.errors += 1;
    }
  }
  return out;
}
