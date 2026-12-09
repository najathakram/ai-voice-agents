import "server-only";
import { verifyPhonicWebhook } from "@/integrations/phonic/verify";
import { PhonicEnvelope } from "@/integrations/phonic/webhook-schema";
import { createServiceClient } from "@/server/supabase-admin";
import { serverEnv } from "@/server/env";

export interface IngestResult {
  status: 200 | 400 | 401 | 500 | 503;
  body: { received: boolean; duplicate?: boolean; error?: string };
}

/**
 * Persist-before-ACK (docs/14 "Event and job semantics"): verify the raw body, store the event
 * in the durable inbox under a unique dedupe key, and only then return 2xx. Processing happens
 * later (processInboxBatch), so a crash after this point loses nothing.
 * Never logs or returns payload content.
 */
export async function ingestPhonicWebhook(rawBody: string, headers: Headers): Promise<IngestResult> {
  const secret = serverEnv().PHONIC_WEBHOOK_SECRET;
  if (!secret) return { status: 503, body: { received: false, error: "not_configured" } };

  const verified = verifyPhonicWebhook(rawBody, headers, secret);
  if (!verified.ok) return { status: 401, body: { received: false, error: verified.reason } };

  const envelope = PhonicEnvelope.safeParse(verified.body);
  if (!envelope.success) return { status: 400, body: { received: false, error: "invalid_envelope" } };

  const { event_type: eventType, data } = envelope.data;
  // One business effect per (event type, conversation): covers Svix retries, concurrent
  // duplicate deliveries and later reconciliation of the same conversation.
  const dedupeKey = `${eventType}:${data.conversation.id}`;

  const supabase = createServiceClient();
  const { data: inserted, error } = await supabase
    .from("webhook_inbox")
    .upsert(
      {
        provider: "phonic",
        dedupe_key: dedupeKey,
        delivery_id: verified.deliveryId,
        event_type: eventType,
        payload: verified.body as Record<string, unknown>,
      },
      { onConflict: "provider,dedupe_key", ignoreDuplicates: true },
    )
    .select("id");

  // 5xx makes the provider retry; the unique key makes the retry safe.
  if (error) return { status: 500, body: { received: false, error: "persist_failed" } };
  return { status: 200, body: { received: true, duplicate: (inserted ?? []).length === 0 } };
}
