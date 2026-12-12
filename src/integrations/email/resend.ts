import "server-only";
import { Resend } from "resend";
import type { EmailMessage, EmailProvider, EmailResult } from "./provider";

/**
 * Resend through the official SDK, `resend@6.43.1` (docs/contracts/provider-contracts.md section 8). The request is
 * `POST /emails` with `from`, `to`, `subject`, `text`, `html` and the `Idempotency-Key` header (the SDK's
 * `idempotencyKey` option). No tags, scheduling, topics or tracking fields are ever sent.
 *
 * The JSON error body shape is UNVERIFIED in the contracts, so the adapter keys off the documented error NAME
 * (section 8 list) and uses a status code only when the SDK returns one; otherwise a name it does not know is retryable
 * (the idempotency key makes a retry safe).
 */

const RETRYABLE_NAMES = new Set([
  "rate_limit_exceeded",
  "daily_quota_exceeded",
  "monthly_quota_exceeded",
  "concurrent_idempotent_requests",
  "application_error",
  "internal_server_error",
  "service_unavailable",
]);
const REJECTED_NAMES = new Set([
  "validation_error",
  "missing_api_key",
  "restricted_api_key",
  "invalid_api_key",
  "invalid_idempotency_key",
  "invalid_idempotent_request",
  "invalid_from_address",
  "invalid_parameter",
  "missing_required_field",
  "invalid_attachment",
  "invalid_access",
  "invalid_permission",
  "suspended_api_key",
  "not_found",
]);

/** The SDK has no timeout of its own. The same 15 seconds the Twilio adapter allows. */
const SEND_TIMEOUT_MS = 15_000;

export interface ResendEmailOptions {
  apiKey: string | undefined;
  /** `Name <address@domain>` on a domain verified in Resend. */
  from: string | undefined;
  /** Test seam. */
  client?: Pick<Resend, "emails">;
}

export function createResendEmail(options: ResendEmailOptions): EmailProvider {
  const configured = () => Boolean(options.apiKey && options.from);
  let client = options.client;
  return {
    configured,
    async send(message: EmailMessage): Promise<EmailResult> {
      if (!options.apiKey || !options.from) return { kind: "not_configured" };
      client ??= new Resend(options.apiKey);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
      try {
        const { data, error } = await client.emails.send(
          { from: options.from, to: message.to, subject: message.subject, text: message.text, html: message.html },
          { idempotencyKey: message.idempotencyKey, signal: controller.signal },
        );
        if (error) {
          if (controller.signal.aborted) return { kind: "retryable", code: "timeout" };
          const name = String(error.name ?? "unknown");
          const status = typeof error.statusCode === "number" ? error.statusCode : null;
          if (RETRYABLE_NAMES.has(name)) return { kind: "retryable", code: name };
          if (REJECTED_NAMES.has(name)) return { kind: "rejected", code: name };
          if (status !== null && status >= 400 && status < 500 && status !== 429) return { kind: "rejected", code: name };
          return { kind: "retryable", code: name };
        }
        if (!data?.id) return { kind: "retryable", code: "no_id_in_answer" };
        return { kind: "sent", providerMessageId: data.id };
      } catch {
        return { kind: "retryable", code: controller.signal.aborted ? "timeout" : "network_error" };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
