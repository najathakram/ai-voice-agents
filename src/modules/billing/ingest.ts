import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { verifyStripeWebhook } from "@/integrations/stripe/verify";
import { createServiceClient } from "@/server/supabase-admin";
import { getConfig } from "@/server/config";

/**
 * Stripe webhook intake, the Phonic shape: precheck, raw body, signature, persist to the durable inbox, then 200.
 * Processing happens later (src/modules/billing/events.ts through processInboxBatch). The stored payload holds ids and
 * the event type only, never card data, amounts or names. Nothing here logs or returns payload content.
 */

export interface StripeIngestResult {
  status: 200 | 400 | 401 | 413 | 500 | 503;
  body: { received: boolean; duplicate?: boolean; requeued?: boolean; ignored?: boolean; error?: string };
}

/** Stripe events are small; 1 MB is far above any of the eleven types below. */
export const MAX_STRIPE_WEBHOOK_BYTES = 1_000_000;

/** The only event types billing acts on. Anything else is acknowledged and not stored. */
export const STRIPE_EVENT_TYPES = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.refunded",
  "charge.dispute.created",
] as const;
export type StripeEventType = (typeof STRIPE_EVENT_TYPES)[number];

function isKnownEventType(t: string): t is StripeEventType {
  return (STRIPE_EVENT_TYPES as readonly string[]).includes(t);
}

const StripeId = z.string().regex(/^[a-z]{1,8}_[A-Za-z0-9_]{1,200}$/);

/** What the inbox row keeps: ids and the type, plus what processing needs to find the object again. */
export const StripeInboxPayload = z.object({
  v: z.literal(1),
  event_id: StripeId,
  event_type: z.enum(STRIPE_EVENT_TYPES),
  created: z.number().int(),
  livemode: z.boolean(),
  /** The id of the event's object: cs_, sub_, in_, re_, ch_ or dp_. */
  object_id: StripeId,
  customer_id: StripeId.nullable(),
  subscription_id: StripeId.nullable(),
  charge_id: StripeId.nullable(),
  payment_intent_id: StripeId.nullable(),
  /** Checkout only: the tenant id our Checkout sent. Compared with billing_customers, never trusted. */
  client_reference_id: z.string().max(200).nullable(),
  /** Checkout only. */
  payment_status: z.string().max(40).nullable(),
});
export type StripeInboxPayload = z.infer<typeof StripeInboxPayload>;

/** A Stripe field is an id string, or an expanded object with an id; anything else is null. */
function idField(value: unknown): string | null {
  const raw =
    typeof value === "string"
      ? value
      : value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string"
        ? (value as { id: string }).id
        : null;
  return raw !== null && StripeId.safeParse(raw).success ? raw : null;
}

function textField(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

/** Picks the ids out of a verified event. Null when the object has no usable id. */
export function toInboxPayload(event: {
  id: string;
  type: StripeEventType;
  created: number;
  livemode: boolean;
  data: { object: Record<string, unknown> };
}): StripeInboxPayload | null {
  const o = event.data.object;
  const objectId = idField(o.id);
  if (!objectId) return null;
  const isCharge = event.type === "charge.refunded";
  const isDispute = event.type === "charge.dispute.created";
  const isRefund = event.type.startsWith("refund.");
  const candidate = {
    v: 1 as const,
    event_id: event.id,
    event_type: event.type,
    created: event.created,
    livemode: event.livemode,
    object_id: objectId,
    customer_id: idField(o.customer),
    subscription_id: event.type === "checkout.session.completed" ? idField(o.subscription) : null,
    charge_id: isCharge ? objectId : isDispute || isRefund ? idField(o.charge) : null,
    payment_intent_id: isCharge || isDispute || isRefund ? idField(o.payment_intent) : null,
    client_reference_id: event.type === "checkout.session.completed" ? textField(o.client_reference_id, 200) : null,
    payment_status: event.type === "checkout.session.completed" ? textField(o.payment_status, 40) : null,
  };
  const parsed = StripeInboxPayload.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** Cheap rejections BEFORE the body is read: unsigned or oversized requests. */
export function precheckStripeWebhook(headers: Headers): StripeIngestResult | null {
  if (headers.get("stripe-signature") === null) {
    return { status: 401, body: { received: false, error: "missing_signature" } };
  }
  const length = Number(headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_STRIPE_WEBHOOK_BYTES) {
    return { status: 413, body: { received: false, error: "too_large" } };
  }
  return null;
}

export interface StripeIngestOptions {
  /** The signing secret; null means "not configured". Omit to read STRIPE_WEBHOOK_SECRET. */
  webhookSecret?: string | null;
  db?: Pick<SupabaseClient, "rpc">;
}

/**
 * Persist-before-ACK: verify the raw body, store the event in the durable inbox under its event id, then return 2xx.
 * A redelivery of a dead event requeues it (inbox_enqueue); any other redelivery is a duplicate and changes nothing.
 */
export async function ingestStripeWebhook(
  rawBody: string,
  headers: Headers,
  options: StripeIngestOptions = {},
): Promise<StripeIngestResult> {
  const secret = options.webhookSecret === undefined ? (await getConfig()).STRIPE_WEBHOOK_SECRET : options.webhookSecret;
  if (!secret) return { status: 503, body: { received: false, error: "not_configured" } };
  if (rawBody.length > MAX_STRIPE_WEBHOOK_BYTES) return { status: 413, body: { received: false, error: "too_large" } };

  const verified = verifyStripeWebhook(rawBody, headers, secret);
  if (!verified.ok) return { status: 401, body: { received: false, error: verified.reason } };

  const event = verified.event;
  // Signed but not an event billing handles: acknowledge so Stripe stops retrying, store nothing.
  if (!isKnownEventType(event.type)) return { status: 200, body: { received: true, ignored: true } };

  const payload = toInboxPayload({ ...event, type: event.type });
  if (!payload) return { status: 400, body: { received: false, error: "invalid_event" } };

  const db = options.db ?? createServiceClient();
  const { data: outcome, error } = await db.rpc("inbox_enqueue", {
    p_provider: "stripe",
    p_dedupe_key: event.id,
    p_delivery_id: event.id,
    p_event_type: event.type,
    p_payload: payload,
  });
  // 5xx makes Stripe retry; the unique event id makes the retry safe.
  if (error) return { status: 500, body: { received: false, error: "persist_failed" } };
  return {
    status: 200,
    body: { received: true, duplicate: outcome === "duplicate", ...(outcome === "requeued" ? { requeued: true } : {}) },
  };
}
