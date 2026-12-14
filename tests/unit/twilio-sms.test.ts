import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTwilioSms, type TwilioMessagesClient } from "@/integrations/twilio/sms";
import { defaultSmsProvider } from "@/modules/texts/send";
import { resetServerEnvForTests, serverEnv } from "@/server/env";

// The stored-value table is empty here: getConfig is the environment (its own tests cover the override).
vi.mock("@/server/config", () => ({ getConfig: async () => serverEnv() }));

const input = { messagingServiceSid: "MG00000000000000000000000000000001", to: "+15125550142", body: "synthetic", statusCallback: "https://app.example.test/api/webhooks/twilio/status?d=c1" };

function stub(behaviour: () => Promise<{ sid: string; status: string }>) {
  const create = vi.fn(behaviour);
  const client: TwilioMessagesClient = { messages: { create } };
  return { client, create };
}
const fail = (e: Record<string, unknown>) => () => Promise.reject(Object.assign(new Error("synthetic"), e));
const make = (live: boolean, client: TwilioMessagesClient) => createTwilioSms({ accountSid: "ACsynthetic", authToken: "synthetic-token", live, client });

describe("createTwilioSms (the real adapter, a stub client)", () => {
  it("transports only with live, a sender sid and keys", () => {
    const { client } = stub(async () => ({ sid: "SM1", status: "queued" }));
    expect(make(true, client).transports(input.messagingServiceSid)).toBe(true);
    expect(make(false, client).transports(input.messagingServiceSid)).toBe(false);
    expect(make(true, client).transports(null)).toBe(false);
    expect(createTwilioSms({ accountSid: undefined, authToken: undefined, live: true }).transports(input.messagingServiceSid)).toBe(false);
    expect(createTwilioSms({ accountSid: "ACsynthetic", authToken: undefined, live: true }).transports(input.messagingServiceSid)).toBe(false);
  });

  it("not live or no sender: not_configured and the client is never called", async () => {
    const { client, create } = stub(async () => ({ sid: "SM1", status: "queued" }));
    expect(await make(false, client).send(input)).toEqual({ kind: "not_configured" });
    expect(await make(true, client).send({ ...input, messagingServiceSid: "" })).toEqual({ kind: "not_configured" });
    expect(create).not.toHaveBeenCalled();
  });

  it("sent returns the sid", async () => {
    const { client, create } = stub(async () => ({ sid: "SM123", status: "queued" }));
    expect(await make(true, client).send(input)).toEqual({ kind: "sent", sid: "SM123", status: "queued" });
    expect(create).toHaveBeenCalledWith({ messagingServiceSid: input.messagingServiceSid, to: input.to, body: input.body, statusCallback: input.statusCallback });
  });

  it("a 500 or a timeout is unknown, never retryable", async () => {
    for (const e of [{ status: 500 }, { status: 502 }, { status: 503, code: 20003 }, { code: "ECONNABORTED", message: "timeout of 15000ms exceeded" }, { message: "socket hang up" }]) {
      const out = await make(true, stub(fail(e)).client).send(input);
      expect(out.kind).toBe("unknown");
    }
    expect(await make(true, stub(fail({ code: "ECONNABORTED" })).client).send(input)).toEqual({ kind: "unknown", timedOut: true });
    // an answer without a sid proves nothing either
    expect((await make(true, stub(async () => ({ sid: "", status: "queued" })).client).send(input)).kind).toBe("unknown");
  });

  it("429 before send is retryable", async () => {
    expect(await make(true, stub(fail({ status: 429, code: 20429 })).client).send(input)).toEqual({ kind: "retryable", code: 20429 });
  });

  it("4xx refusals: 21610 opted out, bad numbers, sender problems, others", async () => {
    const run = (e: Record<string, unknown>) => make(true, stub(fail(e)).client).send(input);
    expect(await run({ status: 400, code: 21610 })).toEqual({ kind: "rejected", code: 21610, reason: "opted_out" });
    expect(await run({ status: 400, code: 21211 })).toEqual({ kind: "rejected", code: 21211, reason: "bad_number" });
    expect(await run({ status: 400, code: 30034 })).toEqual({ kind: "rejected", code: 30034, reason: "sender" });
    expect(await run({ status: 401, code: 20003 })).toEqual({ kind: "rejected", code: 20003, reason: "other" });
  });
});

describe("defaultSmsProvider and TEXTS_LIVE", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "ACsynthetic");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "synthetic-token");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetServerEnvForTests();
  });

  it("only exactly on transports", async () => {
    for (const [value, expected] of [[undefined, false], ["", false], ["off", false], ["true", false], ["1", false], ["ON", false], ["on", true]] as const) {
      vi.stubEnv("TEXTS_LIVE", value);
      resetServerEnvForTests();
      expect((await defaultSmsProvider()).transports("MG00000000000000000000000000000001")).toBe(expected);
    }
  });

  it("without keys it never transports, even when on", async () => {
    vi.stubEnv("TEXTS_LIVE", "on");
    vi.stubEnv("TWILIO_AUTH_TOKEN", undefined);
    resetServerEnvForTests();
    expect((await defaultSmsProvider()).transports("MG00000000000000000000000000000001")).toBe(false);
  });
});
