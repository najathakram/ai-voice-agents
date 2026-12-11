import { randomUUID } from "node:crypto";
import type { SmsProvider, SmsResult, SmsSendInput } from "@/modules/texts/types";

/**
 * A strict in-memory SMS provider. It refuses (throws) anything the real adapter would never be asked to do, so a test
 * fails loudly when the gate lets something wrong through. Nothing here touches the network.
 *
 * `failNext` queues an answer per call, consumed in order. `unknown_after_send` is the dangerous one: the text WAS
 * accepted by the provider but the caller only sees `unknown`.
 */
export type SmsFault = "unknown_after_send" | "unknown_before_send" | "rate_limited" | "opted_out" | "bad_number" | "sender";

export class FakeSms implements SmsProvider {
  /** TEXTS_LIVE and keys present. */
  live = true;
  /** Every message the provider accepted, in order (including ones answered `unknown_after_send`). */
  readonly accepted: SmsSendInput[] = [];
  /** Every call to send(), accepted or not. */
  readonly calls: SmsSendInput[] = [];
  private readonly faults: SmsFault[] = [];
  private n = 0;

  failNext(...faults: SmsFault[]): this {
    this.faults.push(...faults);
    return this;
  }

  transports(messagingServiceSid: string | null): boolean {
    return this.live && messagingServiceSid !== null && messagingServiceSid.length > 0;
  }

  async send(input: SmsSendInput): Promise<SmsResult> {
    this.calls.push(input);
    if (!this.transports(input.messagingServiceSid)) throw new Error("FakeSms: send() called while transports() is false");
    if (!/^\+[1-9]\d{6,14}$/.test(input.to)) throw new Error("FakeSms: `to` is not E.164");
    if (!input.body.trim()) throw new Error("FakeSms: empty body");
    if (!/[?&]d=[dc][0-9a-f-]{36}(&m=[A-Za-z0-9_-]+)?$/i.test(input.statusCallback)) throw new Error("FakeSms: status callback has no ?d=<table letter><id>");
    const fault = this.faults.shift();
    switch (fault) {
      case "unknown_before_send":
        return { kind: "unknown", timedOut: true };
      case "unknown_after_send":
        this.accepted.push(input);
        return { kind: "unknown", timedOut: true };
      case "rate_limited":
        return { kind: "retryable", code: 20429 };
      case "opted_out":
        return { kind: "rejected", code: 21610, reason: "opted_out" };
      case "bad_number":
        return { kind: "rejected", code: 21211, reason: "bad_number" };
      case "sender":
        return { kind: "rejected", code: 30034, reason: "sender" };
      default:
        this.accepted.push(input);
        this.n += 1;
        // Unique across instances: provider ids carry a unique index, and every test file shares one database.
        return { kind: "sent", sid: `SM${randomUUID().replace(/-/g, "")}`, status: "queued" };
    }
  }
}

import type { TextJob } from "@/modules/texts/types";

/** A caller confirmation that passes every gate step at noon New York time, 2026-12-10. Override what a test changes. */
export const NOON = new Date("2026-12-10T17:00:00.000Z");
export const PHONE = "+15125550142";

export function makeCallerJob(over: Partial<TextJob> = {}): TextJob {
  return {
    table: "c",
    id: "11111111-1111-4111-8111-111111111111",
    tenantId: "22222222-2222-4222-8222-222222222222",
    kind: "caller_confirmation",
    attempts: 1,
    toE164: PHONE,
    withheld: false,
    language: "en",
    tenantTimezone: "America/New_York",
    businessName: "Northside Plumbing",
    businessPhoneE164: "+15125550100",
    sender: { scope: "tenant", state: "ready", messagingServiceSid: "MG00000000000000000000000000000001" },
    suppressed: false,
    consentGranted: true,
    firstText: false,
    memberPhoneState: null,
    visit: { startsAt: "2026-12-18T14:30:00.000Z", versionAtEnqueue: 17_660_000_000, currentVersion: 17_660_000_000 },
    vars: { startsAt: "2026-12-18T14:30:00.000Z", eventAt: null, reason: null, callbackE164: null, link: null, code: null },
    ...over,
  };
}

/** An owner urgent text that passes every gate step (verified phone, consent on the platform scope). */
export function makeOwnerJob(over: Partial<TextJob> = {}): TextJob {
  return {
    ...makeCallerJob(),
    table: "d",
    kind: "urgent_call",
    sender: { scope: "platform", state: "ready", messagingServiceSid: "MG00000000000000000000000000000002" },
    memberPhoneState: "verified",
    visit: null,
    vars: { startsAt: null, eventAt: "2026-12-10T17:00:00.000Z", reason: "gas_smell", callbackE164: "+15125550123", link: "https://app.example.test/calls/abc", code: null },
    ...over,
  };
}
