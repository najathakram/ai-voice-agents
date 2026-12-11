/**
 * Shared types for texts (S4). Pure: no imports from the server, safe for unit tests.
 *
 * Owner alerts go out from ONE platform sender, caller texts from each business's own sender. Every text goes through
 * `sendText` (send.ts), the only caller of the Twilio adapter. The rules that decide "send, skip or hold" are in gate.ts.
 */

export const CALLER_TEXT_KINDS = ["caller_confirmation", "caller_moved", "caller_cancelled"] as const;
export type CallerTextKind = (typeof CALLER_TEXT_KINDS)[number];

/** Owner (member) text kinds: only urgent alerts and the code that proves the phone takes texts. */
export const OWNER_TEXT_KINDS = ["urgent_call", "verify_code"] as const;
export type OwnerTextKind = (typeof OWNER_TEXT_KINDS)[number];

export type TextKind = CallerTextKind | OwnerTextKind;

export function isCallerKind(kind: TextKind): kind is CallerTextKind {
  return (CALLER_TEXT_KINDS as readonly string[]).includes(kind);
}

export type TextLanguage = "en" | "es";

/** Fixed labels for why an owner is texted about an urgent call (chair ruling 3). */
export const URGENT_REASONS = ["gas_smell", "carbon_monoxide", "caller_emergency", "booking_waiting"] as const;
export type UrgentReason = (typeof URGENT_REASONS)[number];

/**
 * Why a text was not sent (skipped for good). B3 maps these to plain words; B1 stores them in `skip_reason`.
 * `not_set_up` is also used as the reason on a row that stays `waiting` while texting is not live.
 */
export const TEXT_SKIP_REASONS = [
  "not_allowed",
  "superseded",
  "too_late",
  "bad_number",
  "no_consent",
  "opted_out",
  "sender_not_ready",
  "not_set_up",
] as const;
export type TextSkipReason = (typeof TEXT_SKIP_REASONS)[number];

export type TextStatus = "waiting" | "held" | "sending" | "unknown" | "sent" | "delivered" | "undelivered" | "failed" | "skipped";

/** Monotonic order of the progress statuses. The terminal ones (undelivered, failed, skipped) are outside it. */
export const STATUS_RANK: Readonly<Record<"waiting" | "held" | "sending" | "unknown" | "sent" | "delivered", number>> = {
  waiting: 0,
  held: 1,
  sending: 2,
  unknown: 3,
  sent: 4,
  delivered: 5,
};

export type SenderScope = "platform" | "tenant";
export type SenderState = "not_set_up" | "pending" | "ready" | "suspended";

/**
 * What the gate and the templates need for one claimed text. B1's SQL builds it (`caller_text_context_service`,
 * `owner_text_context_service`), live at send time, and send.ts maps it here. Consent matching is done in SQL
 * (`private.caller_consent_for`: a granted row for this phone whose conversation or call is the visit's); the gate
 * takes the answer.
 */
export interface TextJob {
  /** `d` = notification_deliveries (owner), `c` = caller_texts. Goes into the status callback URL. */
  table: "d" | "c";
  id: string;
  tenantId: string;
  kind: TextKind;
  /** Attempts already made, including this claim. */
  attempts: number;
  toE164: string | null;
  /** The caller's number is withheld or unknown. */
  withheld: boolean;
  language: TextLanguage;
  tenantTimezone: string;
  businessName: string;
  /** The number the caller dialed (caller texts quote it as the number to call). */
  businessPhoneE164: string | null;
  sender: { scope: SenderScope; state: SenderState | null; messagingServiceSid: string | null };
  /** An active (not cleared) suppression exists for this sender scope and phone. */
  suppressed: boolean;
  /** A granted consent covers this recipient (owner: platform scope; caller: this visit's call). */
  consentGranted: boolean;
  /** Caller texts only: no earlier text to this number for this business has left us. The first text carries the rates and STOP/HELP line. */
  firstText: boolean;
  /** Member phone state; owner texts only. `verify_code` is sent to a phone that is still `unverified`. */
  memberPhoneState: "unverified" | "verified" | "stopped" | null;
  /** Caller texts only. `startsAt` is the visit start the text describes. Versions are compared as numbers. */
  visit: { startsAt: string; versionAtEnqueue: number; currentVersion: number } | null;
  vars: {
    /** Caller texts: the time the text talks about (new start, or the cancelled start). */
    startsAt: string | null;
    /** Owner urgent text: when the call came in. */
    eventAt: string | null;
    reason: UrgentReason | null;
    callbackE164: string | null;
    /** Full link into the app, built by the caller of the template; never shortened. */
    link: string | null;
    code: string | null;
  };
}

export type GateInput = {
  now: Date;
  job: TextJob;
  /** SmsProvider.transports(messagingServiceSid) for this job's sender. */
  transportReady: boolean;
};

export type GateDecision =
  | { kind: "send" }
  | { kind: "skip"; reason: TextSkipReason }
  | { kind: "hold"; until: Date; reason: "quiet_hours" | "not_set_up" };

/** What the Twilio adapter says happened. It never throws. */
export type SmsResult =
  | { kind: "sent"; sid: string; status: string }
  /** Nothing was sent and it is safe to try again later (rate limit). */
  | { kind: "retryable"; code: number | null }
  /** Twilio refused the message: nothing was sent. */
  | { kind: "rejected"; code: number | null; reason: "opted_out" | "bad_number" | "sender" | "other" }
  /** No answer, or an answer that does not prove nothing was sent: the text MAY have gone. Never re-sent. */
  | { kind: "unknown"; timedOut: boolean }
  | { kind: "not_configured" };

export interface SmsSendInput {
  messagingServiceSid: string;
  to: string;
  body: string;
  /** Full URL Twilio posts status changes to; carries `?d=<table letter><row id>`. */
  statusCallback: string;
}

export interface SmsProvider {
  /** True only with the account SID, the auth token, this sender's Messaging Service SID and TEXTS_LIVE=on. */
  transports(messagingServiceSid: string | null): boolean;
  send(input: SmsSendInput): Promise<SmsResult>;
}
