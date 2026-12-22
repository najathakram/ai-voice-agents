import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/server/supabase-admin";
import type { BillingAlert, BillingAlertKind } from "./events";

/**
 * The port billing uses to tell a person something (decision: Alerts). The billing jobs never talk to a mailer or to the
 * notification tables: they call BillingNotifier.notify and carry on whatever comes back. It never throws.
 *
 * The real body goes through S4's service wrapper `public.notify_service`, which calls `private.notify` (the private
 * schema is not reachable from the Data API). S4 may not be merged yet, and S4 accepts only some kinds today, so the body
 * detects "no such function" and "kind not accepted" and answers "not_connected" without recording anything. The caller
 * then leaves its own mark (for example the usage alert mark) unset, so the alert goes out once S4 is connected.
 *
 * Every send carries a dedupe key, so asking twice for the same thing is safe (S4 treats (tenant, dedupe key) as unique).
 */
export const BILLING_NOTIFICATION_KINDS = [
  "usage_80",
  "usage_100",
  "payment_failed",
  "refund_proposed",
  "setup_fee_refunded",
  "setup_fee_refund_closed",
  "refund_failed",
  "billing_job_stale",
  "overage_not_billed",
  "billing_attention",
  "billing_lapsed",
  "new_business_paid",
  "service_after_lapse",
  "recording_refusal_not_saved",
  "service_held",
  "service_switch_failed",
] as const;
export type BillingNotificationKind = (typeof BILLING_NOTIFICATION_KINDS)[number];

export type NotificationAudience = "owner" | "manager" | "platform_admin";

/**
 * Who each kind is for. Usage kinds carry minutes, no money, so owner and manager. Payment and the refund result are for the
 * owner, and so is "we finished checking, no new refund" (setup_fee_refund_closed). A refund that waits for a person, a
 * refund that failed and a stopped billing job are for the platform admin only; the owner reads a calm line on the Billing page.
 */
const AUDIENCE: Record<BillingNotificationKind, readonly NotificationAudience[]> = {
  usage_80: ["owner", "manager"],
  usage_100: ["owner", "manager"],
  payment_failed: ["owner"],
  refund_proposed: ["platform_admin"],
  setup_fee_refunded: ["owner"],
  setup_fee_refund_closed: ["owner"],
  refund_failed: ["platform_admin"],
  billing_job_stale: ["platform_admin"],
  overage_not_billed: ["platform_admin"],
  billing_attention: ["platform_admin"],
  billing_lapsed: ["owner", "platform_admin"],
  new_business_paid: ["platform_admin"], // the staff go-live trigger; the owner sees the payment on Billing
  service_after_lapse: ["platform_admin"], // a suspended or lapsed business still receives calls; staff act by hand (runbook)
  service_held: ["platform_admin"], // Q104: switched to the holding line; steps and the 14 day date
  service_switch_failed: ["platform_admin"], // Q104: the live agent could not be switched or restored
  recording_refusal_not_saved: ["platform_admin"], // Q88: not billing, but this is the one staff alert path
};

export function audienceFor(kind: BillingNotificationKind): readonly NotificationAudience[] {
  return AUDIENCE[kind];
}

/**
 * A kind the owner and the platform admin are both told keeps TWO rows in billing_alerts: the owner's (kind and key as
 * raised, marked when the owner was told, retried by the billing job) and the admin's (this kind and key, recorded whatever
 * the owner answered, marked by the admin's email). One row for both would let the admin's email hide an owner who was
 * never told, and an owner told first would leave the admin unmailed.
 */
const ADMIN_KEY_PREFIX = "platform:";
export function adminRowKind(kind: BillingNotificationKind): string {
  return audienceFor(kind).includes("owner") ? `platform_${kind}` : kind;
}

/**
 * The owner kinds whose only memory is their undelivered row, so the billing job hands them over again. The usage kinds
 * are left out: runUsageAlerts works them out again from the period, and sending a late 80 percent row after the 100
 * percent one would tell the owner the wrong thing.
 */
export const OWNER_RETRY_KINDS = ["payment_failed", "setup_fee_refunded", "setup_fee_refund_closed", "billing_lapsed"] as const satisfies readonly BillingNotificationKind[];

export interface BillingNotification {
  kind: BillingNotificationKind;
  /** The business the message is about; null for a platform-wide alert (a stopped job). */
  tenantId: string | null;
  /** The row the message is about (a usage period, a refund row); null for none. */
  subjectId: string | null;
  /** Same thing asked twice gives one alert: `usage_80:<period id>`, `refund_failed:<row id>`. */
  dedupeKey: string;
}

/**
 * sent: handed over. not_connected: nowhere to send it yet (try again later). failed: tried, did not work, and is written
 * down. not_stored: a row that had to be written was not, so this alert exists nowhere for that reader: raise it.
 */
export type NotifyResult = "sent" | "not_connected" | "failed" | "not_stored";

export interface BillingNotifier {
  notify(notification: BillingNotification): Promise<NotifyResult>;
}

/** Which usage kind a threshold sends: 100 and over says the meter is full, anything below is the early warning. */
export function usageKindFor(threshold: number): "usage_80" | "usage_100" {
  return threshold >= 100 ? "usage_100" : "usage_80";
}

const SUBJECT_TYPE = "system";

function isMissingFunction(error: { code?: string }): boolean {
  // PostgREST: PGRST202 (not in the schema cache); Postgres: 42883 (undefined function).
  return error.code === "PGRST202" || error.code === "42883";
}

/** Hands one notification to S4. Never throws. */
async function send(client: SupabaseClient, n: BillingNotification): Promise<NotifyResult> {
  try {
    if (n.tenantId === null) return "not_connected"; // no platform-wide channel exists yet
    // A kind only the platform admin is told (refund_proposed, refund_failed, ...) never reaches the owner's notification call:
    // its only record is the undelivered row the admin's email works from.
    if (!audienceFor(n.kind).includes("owner")) return "not_connected";
    const { data, error } = await client.rpc("notify_service", {
      p_tenant_id: n.tenantId,
      p_kind: n.kind,
      p_subject_type: SUBJECT_TYPE,
      p_subject_id: n.subjectId,
      p_dedupe_key: n.dedupeKey,
    });
    if (error) return isMissingFunction(error) ? "not_connected" : "failed";
    const answer = data as { error?: string } | null;
    if (answer && typeof answer === "object" && typeof answer.error === "string") {
      return answer.error === "invalid" ? "not_connected" : "failed";
    }
    return "sent";
  } catch {
    return "failed";
  }
}

/**
 * Keeps a record of every alert that did not go out (red review, major 4): until S4 has a platform channel and accepts the
 * billing kinds, this table is the only place a stopped job or a refund waiting for a person is written down. The row holds
 * the kind, the business id (or none), the dedupe key and what the send answered, never caller data or an amount. Asking
 * twice for the same dedupe key keeps one row. Returns false when the record could not be written (supabase-js answers an
 * error object, it does not throw): the notifier then answers "not_stored", so the job counts an error rather than staying silent.
 */
async function recordUndelivered(
  client: SupabaseClient,
  row: { kind: string; tenantId: string | null; dedupeKey: string },
  result: NotifyResult,
): Promise<boolean> {
  try {
    const { error } = await client.rpc("billing_alert_record", {
      p_kind: row.kind,
      p_tenant_id: row.tenantId,
      p_dedupe_key: row.dedupeKey,
      p_result: result,
    });
    return !error;
  } catch {
    return false;
  }
}

/**
 * An alert that was recorded as undelivered and has now gone out is marked delivered, so the undelivered count falls. The
 * answer is ignored (false = nothing to mark, the usual case); a failure only leaves the count a little high.
 */
async function markDelivered(client: SupabaseClient, n: BillingNotification): Promise<void> {
  try {
    await client.rpc("billing_alert_mark_delivered", { p_dedupe_key: n.dedupeKey });
  } catch {
    // The row stays counted as undelivered until the next send of the same key.
  }
}

export function createBillingNotifier(client: SupabaseClient = createServiceClient()): BillingNotifier {
  return {
    async notify(n) {
      const result = await send(client, n);
      // The admin's row is written whatever the owner answered, so the admin is told even when the owner was (see adminRowKind).
      const adminRow = audienceFor(n.kind).includes("owner") && audienceFor(n.kind).includes("platform_admin")
        ? await recordUndelivered(client, { kind: adminRowKind(n.kind), tenantId: n.tenantId, dedupeKey: ADMIN_KEY_PREFIX + n.dedupeKey }, "not_connected")
        : true;
      if (result === "sent") {
        await markDelivered(client, n);
        return adminRow ? result : "not_stored";
      }
      // Neither delivered nor written down is a failure the caller must see, whatever the send itself said.
      return (await recordUndelivered(client, n, result)) && adminRow ? result : "not_stored";
    },
  };
}

/** How many recorded alerts nobody has been told about yet. The billing job reports it; S9 refuses to release while it is above zero. */
export async function countUndeliveredAlerts(client: SupabaseClient = createServiceClient()): Promise<number> {
  const { count, error } = await client.from("billing_alerts").select("dedupe_key", { count: "exact", head: true }).is("delivered_at", null);
  if (error) throw new Error("billing read failed");
  return count ?? 0;
}

/** A recording notifier for tests and for local runs without S4: remembers every call, answers a fixed result. */
export function createRecordingNotifier(result: NotifyResult = "sent"): BillingNotifier & { sent: BillingNotification[] } {
  const sent: BillingNotification[] = [];
  return {
    sent,
    async notify(n) {
      sent.push(n);
      return result;
    },
  };
}

/**
 * Which notification each webhook and reconcile alert becomes. Four have their own kind (the owner or the admin is told in
 * words); every other alert is for the platform admin only and shares `billing_attention`, the alert kind being part of the
 * dedupe key so each stays its own message.
 */
const ALERT_KIND: Record<BillingAlertKind, BillingNotificationKind> = {
  checkout_tenant_mismatch: "billing_attention",
  duplicate_payment: "billing_attention",
  unknown_plan: "billing_attention",
  currency_mismatch: "billing_attention",
  setup_fee_held: "billing_attention",
  first_payment_missing: "billing_attention",
  setup_line_missing: "billing_attention",
  setup_item_late: "billing_attention",
  payment_failed: "payment_failed",
  billing_lapsed: "billing_lapsed",
  refund_failed: "refund_failed",
  setup_fee_refunded: "setup_fee_refunded",
  dispute_opened: "billing_attention",
  stripe_inbox_dead: "billing_attention",
  billing_job_stale: "billing_job_stale",
  new_business_paid: "new_business_paid",
};

/** One alert per subscription per spell of non-payment: the key names the spell, because the receiver keeps a key forever. */
export function lapseAlertKey(row: { subscriptionId: string; pastDueSince: string }): string {
  return `lapsed:${row.subscriptionId}:${row.pastDueSince}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Turns an alert (kind plus ids) into the notification it stands for. The same alert always gives the same dedupe key. */
export function notificationForAlert(kind: BillingAlertKind, ids: Record<string, string>): BillingNotification {
  const stable = Object.keys(ids)
    .sort()
    .map((k) => `${k}=${ids[k]}`)
    .join(",");
  const subject = [ids.d4_id, ids.subscription_id, ids.subscription_row_id].find((v): v is string => typeof v === "string" && UUID.test(v)) ?? null;
  const tenant = ids.tenant_id && UUID.test(ids.tenant_id) ? ids.tenant_id : null;
  // The refund finished is told by the webhook and again by the billing job's announce step: one key (refundAlertKeys.succeeded), one owner message.
  const dedupeKey = kind === "setup_fee_refunded" && ids.d4_id && UUID.test(ids.d4_id) ? `setup_fee_refunded:${ids.d4_id}` : `alert:${kind}:${stable}`;
  // The grace-over alert (the billing job) and the unpaid or canceled alert (the webhook) are one owner notice: one key.
  const spellKey = kind === "billing_lapsed" && ids.subscription_row_id && UUID.test(ids.subscription_row_id) && ids.past_due_since
    ? lapseAlertKey({ subscriptionId: ids.subscription_row_id, pastDueSince: ids.past_due_since })
    : dedupeKey;
  return { kind: ALERT_KIND[kind], tenantId: tenant, subjectId: subject, dedupeKey: spellKey };
}

/**
 * A function for S5-B's setBillingAlert: it hands each alert to the notifier. A "not_stored" answer is raised, so the webhook
 * or sweep that asked retries; the retry is safe because the dedupe key is built from exactly (kind, ids) and the receiver
 * keeps one row per key (Q100). A "failed" send is written down, so it is only logged: the billing job hands an owner alert
 * over again (OWNER_RETRY_KINDS; every owner kind raised here is one). The log line names the kind only.
 */
export function createBillingAlert(notifier: BillingNotifier): BillingAlert {
  return async (kind, ids) => {
    const result = await notifier.notify(notificationForAlert(kind, ids));
    if (result === "failed" || result === "not_stored") console.error("billing_alert_failed", kind);
    if (result === "not_stored") throw new Error("billing_alert_failed");
  };
}
