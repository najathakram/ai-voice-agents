/**
 * Email behind a small interface (S4). The adapter never throws and never sets tracking options (open and click
 * tracking stay off, docs/26). A missing key is `not_configured`: the delivery stays `waiting` and is never marked sent.
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** The delivery id. A retry of the same delivery carries the same key, so it can never send twice. */
  idempotencyKey: string;
}

export type EmailResult =
  | { kind: "sent"; providerMessageId: string }
  /** Nothing was sent; try again later (rate limit, quota, 5xx, network). Safe because of the idempotency key. */
  | { kind: "retryable"; code: string }
  /** The provider refused this message for good (bad address, bad request). */
  | { kind: "rejected"; code: string }
  | { kind: "not_configured" };

export interface EmailProvider {
  configured(): boolean;
  send(message: EmailMessage): Promise<EmailResult>;
}
