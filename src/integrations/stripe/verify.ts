import "server-only";
import { constructStripeEvent, type ConstructedEvent } from "./client";

/**
 * Stripe webhook signature check over the RAW body (L-003). The SDK's constructEvent verifies
 * `Stripe-Signature: t=<ts>,v1=<HMAC-SHA256 of "<ts>.<rawBody>">` against the signing secret with a 300 s tolerance,
 * then parses the same string, so the parsed event is exactly the signed bytes. A re-serialized body fails.
 */
export type StripeVerifyResult =
  | { ok: true; event: ConstructedEvent }
  | { ok: false; reason: "missing_signature" | "bad_signature" };

export function verifyStripeWebhook(
  rawBody: string,
  headers: Headers,
  signingSecret: string,
  toleranceSeconds?: number,
): StripeVerifyResult {
  const signature = headers.get("stripe-signature");
  if (!signature) return { ok: false, reason: "missing_signature" };
  try {
    return { ok: true, event: constructStripeEvent(rawBody, signature, signingSecret, toleranceSeconds) };
  } catch {
    // A bad signature, a stale timestamp and an unparsable body all mean the same to the caller: not Stripe's bytes.
    return { ok: false, reason: "bad_signature" };
  }
}
