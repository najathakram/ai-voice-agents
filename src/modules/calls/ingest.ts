import "server-only";
import { toE164 } from "@/integrations/phonic/normalize";
import { verifyPhonicWebhook } from "@/integrations/phonic/verify";
import { PHONIC_EVENT_TYPES, PhonicEnvelope, type PhonicEventType } from "@/integrations/phonic/webhook-schema";
import { createServiceClient } from "@/server/supabase-admin";
import { getConfig } from "@/server/config";
import { holdCallIfOutOfService } from "./held";

export interface IngestResult {
  status: 200 | 400 | 401 | 413 | 500 | 503;
  body: { received: boolean; duplicate?: boolean; requeued?: boolean; ignored?: boolean; error?: string };
}

/** Phonic post-call payloads are JSON with transcripts; 1 MB leaves ample headroom. */
export const MAX_WEBHOOK_BYTES = 1_000_000;

function isKnownEventType(t: string): t is PhonicEventType {
  return (PHONIC_EVENT_TYPES as readonly string[]).includes(t);
}

/** Keys that can carry a tool's bearer secret: a tool call records the headers it was sent with (P51), a tool or agent its template variables. */
const SECRET_KEYS = new Set(["endpoint_headers", "template_variables"]);

/** Our tool credential, `<agent id>.<secret>` (connect mints 43 base64url characters), with or without its scheme word. No nested repeats: linear. */
const CREDENTIAL = /(?:Bearer\s+)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[\w-]{32,}/gi;

/**
 * The body without those keys at any depth, and with our credential masked in any string left (Q151: an echo under a key
 * we do not know). Applied after the signature check and before anything is stored. Only the mask is logged: the keys
 * arrive in ordinary calls.
 */
export function scrubSecrets(value: unknown): unknown {
  let echoed = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const masked = v.replace(CREDENTIAL, "[removed]");
      if (masked !== v) echoed = true;
      return masked;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_KEYS.has(k)).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  const scrubbed = walk(value);
  if (echoed) console.error("phonic_webhook_secret_echo"); // a fixed word only: docs/09-operations.md, first connection
  return scrubbed;
}

/** Cheap rejections BEFORE the body is read (review F6): unsigned or oversized requests. */
export function precheckPhonicWebhook(headers: Headers): IngestResult | null {
  const hasSignature = (headers.get("svix-signature") ?? headers.get("webhook-signature")) !== null;
  if (!hasSignature) return { status: 401, body: { received: false, error: "missing_signature" } };
  const length = Number(headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_WEBHOOK_BYTES) {
    return { status: 413, body: { received: false, error: "too_large" } };
  }
  return null;
}

/**
 * Persist-before-ACK (docs/14 "Event and job semantics"): verify the raw body, store the event
 * in the durable inbox under a unique dedupe key, and only then return 2xx. Processing happens
 * later (processInboxBatch), so a crash after this point loses nothing.
 * Never logs or returns payload content.
 */
export async function ingestPhonicWebhook(rawBody: string, headers: Headers): Promise<IngestResult> {
  const secret = (await getConfig()).PHONIC_WEBHOOK_SECRET;
  if (!secret) return { status: 503, body: { received: false, error: "not_configured" } };
  if (rawBody.length > MAX_WEBHOOK_BYTES) return { status: 413, body: { received: false, error: "too_large" } };

  const verified = verifyPhonicWebhook(rawBody, headers, secret);
  if (!verified.ok) return { status: 401, body: { received: false, error: verified.reason } };

  const envelope = PhonicEnvelope.safeParse(verified.body);
  if (!envelope.success) return { status: 400, body: { received: false, error: "invalid_envelope" } };

  const { event_type: eventType, data } = envelope.data;
  // Signed but not an event we handle: acknowledge so the provider stops retrying, store nothing.
  if (!isKnownEventType(eventType)) return { status: 200, body: { received: true, ignored: true } };

  // One business effect per (event type, conversation): covers Svix retries, concurrent
  // duplicate deliveries and later reconciliation of the same conversation.
  const dedupeKey = `${eventType}:${data.conversation.id}`;

  const db = createServiceClient();
  // Q104: a call of a suspended or lapsed business is counted and nothing of it is stored.
  const info = verified.body as {
    data?: { conversation?: { agent?: { id?: unknown } | null; welcome_message?: unknown }; call_info?: { to_phone_number?: unknown } | null };
  };
  const agentId = info.data?.conversation?.agent?.id;
  const dialed = info.data?.call_info?.to_phone_number;
  try {
    const held = await holdCallIfOutOfService(db, {
      conversationId: data.conversation.id,
      providerAgentId: typeof agentId === "string" ? agentId : null,
      dialed: typeof dialed === "string" ? toE164(dialed) : null,
      greeting: info.data?.conversation?.welcome_message,
    });
    if (held) return { status: 200, body: { received: true, ignored: true } };
  } catch {
    return { status: 500, body: { received: false, error: "persist_failed" } };
  }

  const { data: outcome, error } = await db.rpc("inbox_enqueue", {
    p_provider: "phonic",
    p_dedupe_key: dedupeKey,
    p_delivery_id: verified.deliveryId,
    p_event_type: eventType,
    p_payload: scrubSecrets(verified.body) as Record<string, unknown>,
  });

  // 5xx makes the provider retry; the unique key makes the retry safe.
  if (error) return { status: 500, body: { received: false, error: "persist_failed" } };
  return {
    status: 200,
    body: { received: true, duplicate: outcome === "duplicate", ...(outcome === "requeued" ? { requeued: true } : {}) },
  };
}
