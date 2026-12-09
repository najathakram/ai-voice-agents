import "server-only";
import { Webhook, WebhookVerificationError } from "svix";

/**
 * Phonic delivers webhooks through Svix (Phonic-Co/skills phonic-post-call; Svix docs).
 * The exact header names on Phonic's wire are UNVERIFIED in sandbox (contract register), so both
 * the `svix-*` and the Standard Webhooks `webhook-*` header sets are accepted. The svix library
 * checks the HMAC over `id.timestamp.rawBody` and enforces a 5-minute timestamp tolerance.
 */
export type VerifyResult =
  | { ok: true; deliveryId: string; body: unknown }
  | { ok: false; reason: "missing_headers" | "bad_signature" };

export function verifyPhonicWebhook(
  rawBody: string,
  headers: Headers,
  signingSecret: string,
): VerifyResult {
  const id = headers.get("svix-id") ?? headers.get("webhook-id");
  const timestamp = headers.get("svix-timestamp") ?? headers.get("webhook-timestamp");
  const signature = headers.get("svix-signature") ?? headers.get("webhook-signature");
  if (!id || !timestamp || !signature) return { ok: false, reason: "missing_headers" };

  try {
    // svix@2.11 verify() returns undefined unless asked to parse; verify, then parse the SAME
    // raw string ourselves so the parsed object is exactly the signed bytes.
    new Webhook(signingSecret).verify(rawBody, {
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": signature,
    });
  } catch (error) {
    if (error instanceof WebhookVerificationError) return { ok: false, reason: "bad_signature" };
    throw error;
  }
  try {
    return { ok: true, deliveryId: id, body: JSON.parse(rawBody) as unknown };
  } catch {
    return { ok: false, reason: "bad_signature" };
  }
}
