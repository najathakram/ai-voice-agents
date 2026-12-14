import "server-only";
import twilio from "twilio";
import type { SmsProvider, SmsResult, SmsSendInput } from "@/modules/texts/types";

/**
 * Twilio Programmable Messaging over the official `twilio` SDK (docs/contracts/provider-contracts.md section 16).
 * This file holds the ONLY `messages.create` call in the repository, and only `src/modules/texts/send.ts` imports it
 * (tests/unit/texts-census.test.ts keeps it that way): every text passes the gate first.
 *
 * Never throws and never logs a number, a body or a token. What it tells the caller:
 *  - `sent`: Twilio accepted the message and returned a SID;
 *  - `retryable`: HTTP 429 (nothing was created);
 *  - `rejected`: another 4xx, which Twilio documents as a refusal of the request (nothing was created);
 *  - `unknown`: no answer, a timeout, any 5xx or anything else. The message MAY have been created, so it is never re-sent;
 *  - `not_configured`: a key, the Messaging Service SID or TEXTS_LIVE=on is missing, nothing was attempted.
 */

/** Error codes the Twilio error directory pairs with a refusal of one recipient or sender (UNVERIFIED beyond 21610 and 30034, contracts 14). */
const OPTED_OUT = new Set([21610]);
// 21401 is "the sender you provided is not valid" (the From side), not a bad recipient: its error page says so.
const BAD_NUMBER = new Set([21211, 21214, 21217, 21614]);
const SENDER_PROBLEM = new Set([30034, 21606, 21401]);

export interface TwilioMessagesClient {
  messages: {
    create(params: { messagingServiceSid: string; to: string; body: string; statusCallback: string }): Promise<{ sid: string; status: string }>;
  };
}

export interface TwilioSmsOptions {
  accountSid: string | undefined;
  authToken: string | undefined;
  /** TEXTS_LIVE=on. Nothing is sent without it. */
  live: boolean;
  /** Test seam; the default is the SDK client. */
  client?: TwilioMessagesClient;
  timeoutMs?: number;
}

function numberField(err: unknown, key: "status" | "code"): number | null {
  const v = (err as Record<string, unknown> | null)?.[key];
  return typeof v === "number" ? v : null;
}

function classify(err: unknown): SmsResult {
  const status = numberField(err, "status");
  const code = numberField(err, "code");
  if (status === null) {
    const text = `${(err as { code?: unknown })?.code ?? ""} ${(err as { message?: unknown })?.message ?? ""}`;
    return { kind: "unknown", timedOut: /timeout|timed out|ECONNABORTED|ETIMEDOUT/i.test(text) };
  }
  if (status === 429) return { kind: "retryable", code };
  if (status >= 400 && status < 500) {
    if (code !== null && OPTED_OUT.has(code)) return { kind: "rejected", code, reason: "opted_out" };
    if (code !== null && BAD_NUMBER.has(code)) return { kind: "rejected", code, reason: "bad_number" };
    if (code !== null && SENDER_PROBLEM.has(code)) return { kind: "rejected", code, reason: "sender" };
    return { kind: "rejected", code, reason: "other" };
  }
  return { kind: "unknown", timedOut: false };
}

export function createTwilioSms(options: TwilioSmsOptions): SmsProvider {
  let client = options.client;
  const getClient = (): TwilioMessagesClient => {
    client ??= twilio(options.accountSid, options.authToken, { timeout: options.timeoutMs ?? 15_000 }) as unknown as TwilioMessagesClient;
    return client;
  };
  const ready = (sid: string | null) => Boolean(options.live && sid && (options.client || (options.accountSid && options.authToken)));
  return {
    transports: (sid) => ready(sid),
    async send(input: SmsSendInput): Promise<SmsResult> {
      if (!ready(input.messagingServiceSid)) return { kind: "not_configured" };
      try {
        const message = await getClient().messages.create({
          messagingServiceSid: input.messagingServiceSid,
          to: input.to,
          body: input.body,
          statusCallback: input.statusCallback,
        });
        if (!message?.sid) return { kind: "unknown", timedOut: false };
        return { kind: "sent", sid: message.sid, status: String(message.status ?? "") };
      } catch (err) {
        return classify(err);
      }
    },
  };
}
