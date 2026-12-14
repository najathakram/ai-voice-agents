import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { parseFormBody, verifyTwilioRequest } from "@/integrations/twilio/verify";
import { getConfig } from "@/server/config";
import { createServiceClient } from "@/server/supabase-admin";
import { matchOptOut } from "./optout-words";
import { mapTwilioStatus, parseSenderParam, parseStatusParam, recordTextStatus } from "./status";

/**
 * Twilio webhooks, second half. The routes verify the signature, keep the facts below in `webhook_inbox`, and answer 200
 * with empty TwiML; the inbox processor (src/modules/calls/process.ts) hands the rows to `applyTwilioInboxRow`.
 *
 * What is kept: SIDs, the two numbers, OptOutType, our own keyword match, MessageStatus, ErrorCode. The BODY of a reply
 * is read in memory to find a stop word and is never stored, logged or passed on (decision S4). The tenant is never read
 * from the payload: SQL finds it from the MessagingServiceSid to `text_senders` mapping.
 */

export class InboundPermanentError extends Error {}

export interface InboxLikeRow {
  id: number;
  provider: string;
  event_type: string;
  payload: unknown;
}

const InboundPayload = z.object({
  message_sid: z.string().min(1),
  messaging_service_sid: z.string().min(1),
  from: z.string().min(1),
  to: z.string().nullish(),
  opt_out_type: z.enum(["STOP", "START", "HELP"]).nullish(),
  opt_out_match: z.literal("keyword_app").nullish(),
});

const StatusPayload = z.object({
  message_sid: z.string().min(1),
  messaging_service_sid: z.string().nullish(),
  message_status: z.string().min(1),
  error_code: z.number().int().nullish(),
  /** `?d=` from the callback URL. */
  d: z.string().min(1),
});

export type TwilioInboundParams = Record<string, string>;

/** The inbox payload for an inbound text. Reads the body only to match a stop word; the body is not in the result. */
export function buildInboundPayload(params: TwilioInboundParams): Record<string, unknown> | null {
  const sid = params.MessageSid ?? params.SmsMessageSid;
  const service = params.MessagingServiceSid;
  const from = params.From;
  if (!sid || !service || !from) return null;
  const optOutType = params.OptOutType?.toUpperCase();
  return {
    message_sid: sid,
    messaging_service_sid: service,
    from,
    to: params.To ?? null,
    opt_out_type: optOutType === "STOP" || optOutType === "START" || optOutType === "HELP" ? optOutType : null,
    opt_out_match: matchOptOut(params.Body),
  };
}

/** The inbox payload for a status callback (`d` is the value of the `d` query parameter). */
export function buildStatusPayload(params: TwilioInboundParams, d: string | null, m: string | null = null): Record<string, unknown> | null {
  const sid = params.MessageSid ?? params.SmsSid;
  const status = params.MessageStatus ?? params.SmsStatus;
  if (!sid || !status || !d) return null;
  const code = params.ErrorCode ? Number.parseInt(params.ErrorCode, 10) : null;
  return {
    message_sid: sid,
    messaging_service_sid: params.MessagingServiceSid ?? m,
    message_status: status,
    error_code: Number.isFinite(code) ? code : null,
    d,
  };
}

/**
 * Applies one `twilio` inbox row. Returns the tenant id for `inbox_complete` (always null here: the SQL recorders resolve the tenant from the Messaging Service mapping and the inbox row keeps none). Throws `InboundPermanentError` for a row that can never work.
 */
export async function applyTwilioInboxRow(db: SupabaseClient, row: InboxLikeRow): Promise<string | null> {
  if (row.event_type === "sms.inbound") {
    const p = InboundPayload.safeParse(row.payload);
    if (!p.success) throw new InboundPermanentError("twilio_payload_schema_mismatch");
    const { data, error } = await db.rpc("text_inbound_record_service", {
      p_messaging_service_sid: p.data.messaging_service_sid,
      p_from_e164: p.data.from,
      p_message_sid: p.data.message_sid,
      p_opt_out_type: p.data.opt_out_type ?? null,
      p_opt_out_match: p.data.opt_out_match ?? null,
    });
    if (error) {
      if (error.code === "P0002" || error.code === "23514") throw new InboundPermanentError(`inbound_rejected_${error.code}`);
      throw new Error("inbound_record_failed");
    }
    // "unknown_sender" means the Messaging Service is not one of ours: nothing to apply, never retried.
    if ((data as { result?: unknown } | null)?.result === "unknown_sender") throw new InboundPermanentError("inbound_unknown_sender");
    return null;
  }
  if (row.event_type === "sms.status") {
    const p = StatusPayload.safeParse(row.payload);
    if (!p.success) throw new InboundPermanentError("twilio_payload_schema_mismatch");
    const target = parseStatusParam(p.data.d);
    const status = mapTwilioStatus(p.data.message_status);
    if (!target) throw new InboundPermanentError("status_without_target");
    if (!status) return null;
    const result = await recordTextStatus(db, {
      table: target.table,
      id: target.id,
      status,
      providerSid: p.data.message_sid,
      errorCode: p.data.error_code ?? null,
      messagingServiceSid: p.data.messaging_service_sid ?? null,
    });
    // A callback whose MessageSid or tenant does not match the row is a stranger's: never retried, never applied.
    if (result.result === "rejected") throw new InboundPermanentError(`status_rejected_${result.reason}`);
    return null;
  }
  throw new InboundPermanentError("unsupported_twilio_event");
}

/** Twilio posts small forms; 64 KB is far above any real one. */
export const MAX_TWILIO_WEBHOOK_BYTES = 64_000;

export interface TwilioIngestResult {
  status: 200 | 400 | 401 | 413 | 500 | 503;
  /** Reason for a refusal, never content. */
  error?: string;
}

/** Cheap rejections BEFORE the body is read: no signature, or too large. */
export function precheckTwilioWebhook(headers: Headers): TwilioIngestResult | null {
  if (!headers.get("x-twilio-signature")) return { status: 401, error: "missing_signature" };
  const length = Number(headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_TWILIO_WEBHOOK_BYTES) return { status: 413, error: "too_large" };
  return null;
}

/**
 * Verify, then persist, then (the route) ACK. The signed URL is built from APP_BASE_URL plus the path and query Twilio
 * called, never from the request's own Host header. Statuses that change nothing for us (queued, sending) are
 * acknowledged and not stored. Persist-before-ACK: a failed insert is a 500 so Twilio tries again; the unique dedupe
 * key makes that safe.
 */
export async function ingestTwilioWebhook(input: {
  kind: "inbound" | "status";
  rawBody: string;
  headers: Headers;
  pathname: string;
  search: string;
  db?: SupabaseClient;
}): Promise<TwilioIngestResult> {
  const env = await getConfig();
  if (!env.TWILIO_AUTH_TOKEN || !env.APP_BASE_URL) return { status: 503, error: "not_configured" };
  if (input.rawBody.length > MAX_TWILIO_WEBHOOK_BYTES) return { status: 413, error: "too_large" };

  const url = `${env.APP_BASE_URL.replace(/\/+$/, "")}${input.pathname}${input.search}`;
  const params = parseFormBody(input.rawBody);
  const verified = verifyTwilioRequest({
    authToken: env.TWILIO_AUTH_TOKEN,
    signature: input.headers.get("x-twilio-signature"),
    url,
    params,
    signatureSettings: input.headers.get("x-twilio-webhooks-signature-settings"),
  });
  if (!verified.ok) return { status: 401, error: verified.reason };

  let dedupeKey: string;
  let eventType: string;
  let payload: Record<string, unknown> | null;
  if (input.kind === "inbound") {
    payload = buildInboundPayload(params);
    if (!payload) return { status: 400, error: "invalid_inbound" };
    dedupeKey = `inbound:${payload.message_sid as string}`;
    eventType = "sms.inbound";
  } else {
    const d = new URLSearchParams(input.search).get("d");
    payload = buildStatusPayload(params, d, parseSenderParam(new URLSearchParams(input.search).get("m")));
    if (!payload) return { status: 400, error: "invalid_status" };
    if (!mapTwilioStatus(payload.message_status as string)) return { status: 200 };
    dedupeKey = `status:${payload.message_sid as string}:${String(payload.message_status).toLowerCase()}`;
    eventType = "sms.status";
  }

  const { error } = await (input.db ?? createServiceClient()).rpc("inbox_enqueue", {
    p_provider: "twilio",
    p_dedupe_key: dedupeKey,
    p_delivery_id: payload.message_sid as string,
    p_event_type: eventType,
    p_payload: payload,
  });
  if (error) return { status: 500, error: "persist_failed" };
  return { status: 200 };
}
