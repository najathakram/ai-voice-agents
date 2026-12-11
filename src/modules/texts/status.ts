import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Status callbacks from Twilio, through the one recorder in SQL. `text_status_record_service` is monotonic (waiting <
 * held < sending < unknown < sent < delivered; undelivered, failed and skipped are final; a late `sent` after
 * `delivered` is a no-op), refuses a callback whose MessageSid differs from the stored one, and checks the tenant from
 * the Messaging Service mapping. `sendText`'s own result goes through the sibling finish functions in send.ts, which
 * use the same rank function in SQL.
 */

/** `d` = notification_deliveries (owner texts), `c` = caller_texts. */
export type StatusTable = "d" | "c";

export interface StatusRecord {
  table: StatusTable;
  id: string;
  status: "sent" | "delivered" | "undelivered" | "failed";
  providerSid: string;
  errorCode?: number | null;
  /** From the callback: the sender mapping must agree with the row's tenant. */
  messagingServiceSid?: string | null;
}

export type StatusRecordResult = { result: "applied" | "noop" } | { result: "rejected"; reason: string };

export async function recordTextStatus(db: SupabaseClient, r: StatusRecord): Promise<StatusRecordResult> {
  const { data, error } = await db.rpc("text_status_record_service", {
    p_table: r.table,
    p_id: r.id,
    p_message_sid: r.providerSid,
    p_status: r.status,
    p_error_code: r.errorCode == null ? null : String(r.errorCode),
    p_messaging_service_sid: r.messagingServiceSid ?? null,
  });
  if (error) throw new Error("text_status_record_failed");
  const out = data as { result?: string; reason?: string } | null;
  if (out?.result === "applied" || out?.result === "noop") return { result: out.result };
  return { result: "rejected", reason: out?.reason ?? "unknown" };
}

/** Twilio's message statuses we act on. queued, accepted, sending and scheduled change nothing for us. */
export function mapTwilioStatus(s: string | null | undefined): "sent" | "delivered" | "undelivered" | "failed" | null {
  switch ((s ?? "").toLowerCase()) {
    case "sent":
      return "sent";
    case "delivered":
      return "delivered";
    case "undelivered":
      return "undelivered";
    case "failed":
      return "failed";
    default:
      return null;
  }
}

const D_PARAM = /^([dc])([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** `?d=<table letter><row id>` on the status callback URL. */
export function parseStatusParam(d: string | null | undefined): { table: StatusTable; id: string } | null {
  const m = D_PARAM.exec(d ?? "");
  return m ? { table: m[1]!.toLowerCase() as StatusTable, id: m[2]!.toLowerCase() } : null;
}

/** `&m=<Messaging Service SID>` on the status callback URL: our own copy of the sender, signed with the URL. */
const M_PARAM = /^[A-Za-z0-9_-]{5,64}$/;

export function parseSenderParam(m: string | null | undefined): string | null {
  return m && M_PARAM.test(m) ? m : null;
}

/**
 * Twilio signs the full URL, so the row and the sender named in it are authenticated by the signature. The recorder
 * needs the sender and the callback body may not carry MessagingServiceSid, so we never depend on it (contracts 14.4).
 */
export function buildStatusCallbackUrl(appBaseUrl: string, table: StatusTable, id: string, messagingServiceSid?: string | null): string {
  const m = messagingServiceSid && M_PARAM.test(messagingServiceSid) ? `&m=${messagingServiceSid}` : "";
  return `${appBaseUrl.replace(/\/+$/, "")}/api/webhooks/twilio/status?d=${table}${id}${m}`;
}
