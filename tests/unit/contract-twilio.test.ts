import twilio from "twilio";
import { describe, expect, it } from "vitest";
import { createTwilioSms, type TwilioMessagesClient } from "@/integrations/twilio/sms";
import { parseFormBody, verifyTwilioRequest } from "@/integrations/twilio/verify";
import { buildInboundPayload, buildStatusPayload } from "@/modules/texts/inbound";
import { mapTwilioStatus } from "@/modules/texts/status";
import { contractFixture } from "../support/contract-fixture";

/** The adapter and the webhook intake against Twilio's own published shapes (tests/fixtures/contracts/twilio). */
const input = { messagingServiceSid: "MGaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", to: "+14155552345", body: "synthetic", statusCallback: "https://app.example.test/api/webhooks/twilio/status?d=c1" };

/** The real twilio-node client; only its HTTP transport is replaced by the fixture answer. */
function sms(answer: { statusCode: number; body: unknown }) {
  const seen: Array<{ method: string; uri: string; data: Record<string, unknown> }> = [];
  const httpClient = {
    request: async (opts: { method: string; uri: string; data?: Record<string, unknown> }) => {
      seen.push({ method: opts.method, uri: opts.uri, data: opts.data ?? {} });
      return { statusCode: answer.statusCode, body: answer.body, headers: {} };
    },
  };
  const client = twilio("ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "synthetic-token", { httpClient: httpClient as never }) as unknown as TwilioMessagesClient;
  return { provider: createTwilioSms({ accountSid: "ACsynthetic", authToken: "synthetic", live: true, client }), seen };
}

describe("Twilio messages.create", () => {
  it("reads sid and status from the official 201 examples and sends the documented parameter names", async () => {
    for (const name of ["createWithMessagingService", "createWithQueuedStatus"]) {
      const body = contractFixture<{ sid: string; status: string }>("twilio", `rest-message-create-${name}`);
      const { provider, seen } = sms({ statusCode: 201, body });
      expect(await provider.send(input)).toEqual({ kind: "sent", sid: body.sid, status: body.status });
      expect(seen[0]!.method).toBe("post");
      expect(seen[0]!.uri).toMatch(/\/2010-04-01\/Accounts\/AC[a-z]+\/Messages\.json$/);
      expect(Object.keys(seen[0]!.data).sort()).toEqual(["Body", "MessagingServiceSid", "StatusCallback", "To"]);
    }
  });

  it("classifies the documented error bodies the way the error directory describes them", async () => {
    const errors = contractFixture<Array<{ status: number; code: number }>>("twilio", "rest-errors");
    const expected: Record<number, unknown> = {
      21610: { kind: "rejected", code: 21610, reason: "opted_out" },
      21211: { kind: "rejected", code: 21211, reason: "bad_number" },
      20429: { kind: "retryable", code: 20429 },
    };
    for (const e of errors) expect(await sms({ statusCode: e.status, body: e }).provider.send(input), String(e.code)).toEqual(expected[e.code]);
  });

  it("21401 (the sender is not valid) is a sender problem, not a bad recipient", async () => {
    const body = { status: 400, code: 21401, message: "synthetic", more_info: "https://www.twilio.com/docs/errors/21401" };
    expect(await sms({ statusCode: 400, body }).provider.send(input)).toEqual({ kind: "rejected", code: 21401, reason: "sender" });
  });
});

describe("Twilio webhooks", () => {
  const url = "https://app.example.test/api/webhooks/twilio/inbound";

  it("inbound SMS: documented parameters, signature check, inbox payload", () => {
    const params = contractFixture<Record<string, string>>("twilio", "webhook-inbound-sms");
    const signature = twilio.getExpectedTwilioSignature("synthetic-token", url, params);
    // The form body as Twilio sends it, parsed by our parser, verified against the real SDK's signature.
    const parsed = parseFormBody(new URLSearchParams(params).toString());
    expect(verifyTwilioRequest({ authToken: "synthetic-token", signature, url, params: parsed })).toEqual({ ok: true });
    expect(verifyTwilioRequest({ authToken: "other", signature, url, params: parsed })).toEqual({ ok: false, reason: "bad_signature" });
    expect(buildInboundPayload(parsed)).toEqual({
      message_sid: params.MessageSid,
      messaging_service_sid: params.MessagingServiceSid,
      from: "+14017122661",
      to: "+15558675310",
      opt_out_type: "STOP",
      opt_out_match: "keyword_app",
    });
  });

  it("status callbacks: the documented sent example and an undelivered one with ErrorCode", () => {
    const sent = contractFixture<Record<string, string>>("twilio", "webhook-status-callback-sent");
    // The example carries no MessagingServiceSid: the sender then comes from our own `m` query parameter.
    expect(buildStatusPayload(sent, "c1", "MGaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toEqual({
      message_sid: sent.MessageSid,
      messaging_service_sid: "MGaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      message_status: "sent",
      error_code: null,
      d: "c1",
    });
    const bad = contractFixture<Record<string, string>>("twilio", "webhook-status-callback-undelivered");
    expect(buildStatusPayload(bad, "c1")).toMatchObject({ message_status: "undelivered", error_code: 30003, messaging_service_sid: null });
    // Statuses the Message resource page lists; the 201 examples above answer "queued", which changes nothing for us.
    expect(["queued", "sent", "delivered", "undelivered", "failed"].map((s) => mapTwilioStatus(s))).toEqual([null, "sent", "delivered", "undelivered", "failed"]);
  });
});
