import { randomUUID } from "node:crypto";
import type { EmailMessage, EmailProvider, EmailResult } from "@/integrations/email/provider";

/**
 * A strict in-memory email provider. Same idempotency rule as Resend: a second send with the same key does not send a
 * second message, it returns the first answer. Nothing here touches the network.
 */
export type EmailFault = "retryable" | "rejected";

export class FakeEmail implements EmailProvider {
  /** A key is present. When false, send() answers `not_configured`. */
  hasKey = true;
  /** Messages actually delivered, one per idempotency key. */
  readonly delivered: EmailMessage[] = [];
  /** Every call to send(). */
  readonly calls: EmailMessage[] = [];
  private readonly byKey = new Map<string, string>();
  private readonly faults: EmailFault[] = [];

  failNext(...faults: EmailFault[]): this {
    this.faults.push(...faults);
    return this;
  }

  configured(): boolean {
    return this.hasKey;
  }

  async send(message: EmailMessage): Promise<EmailResult> {
    this.calls.push(message);
    if (!this.hasKey) return { kind: "not_configured" };
    if (!message.idempotencyKey) throw new Error("FakeEmail: missing idempotency key");
    if (!message.to.includes("@")) throw new Error("FakeEmail: `to` is not an address");
    const fault = this.faults.shift();
    if (fault === "retryable") return { kind: "retryable", code: "rate_limit_exceeded" };
    if (fault === "rejected") return { kind: "rejected", code: "validation_error" };
    const prior = this.byKey.get(message.idempotencyKey);
    if (prior) return { kind: "sent", providerMessageId: prior };
    // Unique across instances: provider ids carry a unique index, and every test file shares one database.
    // Resend answers a bare UUID (docs example), so the fake does too.
    const id = randomUUID();
    this.byKey.set(message.idempotencyKey, id);
    this.delivered.push(message);
    return { kind: "sent", providerMessageId: id };
  }
}
