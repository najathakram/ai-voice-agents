import "server-only";
import { getSignatureAlgorithm, validateRequest } from "twilio/lib/webhooks/webhooks";

/**
 * `X-Twilio-Signature` check (docs/contracts/provider-contracts.md sections 2.3 and 14). Twilio signs the exact URL it
 * was given, query string included, plus the form fields sorted by name. The URL is therefore never taken from the
 * request: the caller builds it from APP_BASE_URL, and a mismatch fails closed. Only the account auth token is
 * supported as the key; a request signed with a shared key (header `X-Twilio-Webhooks-Signature-Settings`) fails
 * unless the same secret is configured, which it is not.
 */
export type TwilioVerifyResult = { ok: true } | { ok: false; reason: "missing_signature" | "bad_signature" };

export function verifyTwilioRequest(input: {
  authToken: string;
  signature: string | null;
  /** Exact URL configured in Twilio, with its query string. */
  url: string;
  /** Form fields exactly as received. */
  params: Record<string, string>;
  /** Value of `X-Twilio-Webhooks-Signature-Settings`, when present. */
  signatureSettings?: string | null;
}): TwilioVerifyResult {
  if (!input.signature) return { ok: false, reason: "missing_signature" };
  const algorithm = getSignatureAlgorithm(input.signatureSettings);
  const valid = validateRequest(input.authToken, input.signature, input.url, input.params, algorithm);
  return valid ? { ok: true } : { ok: false, reason: "bad_signature" };
}

/** Form body to a plain object. A repeated field keeps its last value (Twilio does not repeat fields on these webhooks). */
export function parseFormBody(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
  return out;
}
