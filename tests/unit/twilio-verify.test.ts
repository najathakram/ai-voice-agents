import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getExpectedTwilioSignature } from "twilio/lib/webhooks/webhooks";
import { parseFormBody, verifyTwilioRequest } from "@/integrations/twilio/verify";
import { ingestTwilioWebhook, precheckTwilioWebhook } from "@/modules/texts/inbound";
import { resetServerEnvForTests, serverEnv } from "@/server/env";

// The stored-value table is empty here: getConfig is the environment (its own tests cover the override).
const stored = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock("@/server/config", () => ({ getConfig: async () => ({ ...serverEnv(), ...stored }) }));

const TOKEN = "synthetic-twilio-auth-token";
const BASE = "https://app.example.test";
const SID = `SM${"a".repeat(32)}`;
const MG = `MG${"b".repeat(32)}`;
const ID = "11111111-1111-4111-8111-111111111111";

describe("verifyTwilioRequest", () => {
  const params = { MessageSid: SID, MessageStatus: "delivered", To: "+15125550142" };
  const url = `${BASE}/api/webhooks/twilio/status?d=c${ID}`;
  const sig = getExpectedTwilioSignature(TOKEN, url, params);

  it("accepts the exact URL with its query and the exact fields", () => {
    expect(verifyTwilioRequest({ authToken: TOKEN, signature: sig, url, params })).toEqual({ ok: true });
  });

  it("a body changed after signing is rejected; exact URL with query is signed", () => {
    expect(verifyTwilioRequest({ authToken: TOKEN, signature: sig, url, params: { ...params, MessageStatus: "failed" } })).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyTwilioRequest({ authToken: TOKEN, signature: sig, url, params: { ...params, Extra: "1" } })).toEqual({ ok: false, reason: "bad_signature" });
    // The query is part of what was signed: dropping it, changing it, or another host fails.
    expect(verifyTwilioRequest({ authToken: TOKEN, signature: sig, url: `${BASE}/api/webhooks/twilio/status`, params }).ok).toBe(false);
    expect(verifyTwilioRequest({ authToken: TOKEN, signature: sig, url: `${BASE}/api/webhooks/twilio/status?d=c${ID.replace("1", "2")}`, params }).ok).toBe(false);
    expect(verifyTwilioRequest({ authToken: TOKEN, signature: sig, url: url.replace("app.example.test", "evil.example.test"), params }).ok).toBe(false);
    expect(verifyTwilioRequest({ authToken: "another-token", signature: sig, url, params }).ok).toBe(false);
  });

  it("a missing signature is its own reason", () => {
    expect(verifyTwilioRequest({ authToken: TOKEN, signature: null, url, params })).toEqual({ ok: false, reason: "missing_signature" });
  });

  it("parses a form body", () => {
    expect(parseFormBody("A=1&B=hello%20world&C=")).toEqual({ A: "1", B: "hello world", C: "" });
  });
});

function fakeDb() {
  const rpc = vi.fn(async () => ({ data: "inserted", error: null }));
  return { db: { rpc } as unknown as SupabaseClient, rpc };
}

function signed(path: string, search: string, params: Record<string, string>) {
  const signature = getExpectedTwilioSignature(TOKEN, `${BASE}${path}${search}`, params);
  const rawBody = new URLSearchParams(params).toString();
  return { rawBody, headers: new Headers({ "x-twilio-signature": signature }) };
}

describe("ingestTwilioWebhook (verify, then persist)", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
    vi.stubEnv("TWILIO_AUTH_TOKEN", TOKEN);
    vi.stubEnv("APP_BASE_URL", BASE);
    resetServerEnvForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetServerEnvForTests();
    for (const k of Object.keys(stored)) delete stored[k];
  });

  it("verifies against the stored auth token when one is saved, not the environment's", async () => {
    stored.TWILIO_AUTH_TOKEN = "stored-synthetic-token";
    const { db, rpc } = fakeDb();
    const params = { MessageSid: SID, MessagingServiceSid: MG, From: "+15125550142", Body: "STOP" };
    const path = "/api/webhooks/twilio/inbound";
    const rawBody = new URLSearchParams(params).toString();
    const sign = (token: string) => new Headers({ "x-twilio-signature": getExpectedTwilioSignature(token, `${BASE}${path}`, params) });
    const input = { kind: "inbound" as const, rawBody, pathname: path, search: "", db };
    expect((await ingestTwilioWebhook({ ...input, headers: sign(TOKEN) })).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(await ingestTwilioWebhook({ ...input, headers: sign("stored-synthetic-token") })).toEqual({ status: 200 });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("stores an inbound reply under inbound:<sid> without the body, then acknowledges", async () => {
    const { db, rpc } = fakeDb();
    const params = { MessageSid: SID, MessagingServiceSid: MG, From: "+15125550142", To: "+15125550100", Body: "call me about the Johnson house", OptOutType: "STOP" };
    const { rawBody, headers } = signed("/api/webhooks/twilio/inbound", "", params);
    const r = await ingestTwilioWebhook({ kind: "inbound", rawBody, headers, pathname: "/api/webhooks/twilio/inbound", search: "", db });
    expect(r).toEqual({ status: 200 });
    expect(rpc).toHaveBeenCalledTimes(1);
    const args = (rpc.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(args).toMatchObject({ p_provider: "twilio", p_dedupe_key: `inbound:${SID}`, p_event_type: "sms.inbound", p_delivery_id: SID });
    expect(JSON.stringify(args)).not.toContain("Johnson");
  });

  it("refuses a bad signature and stores nothing (verify before persist)", async () => {
    const { db, rpc } = fakeDb();
    const params = { MessageSid: SID, MessagingServiceSid: MG, From: "+15125550142", Body: "STOP" };
    const { rawBody } = signed("/api/webhooks/twilio/inbound", "", params);
    const r = await ingestTwilioWebhook({ kind: "inbound", rawBody, headers: new Headers({ "x-twilio-signature": "AAAA" }), pathname: "/api/webhooks/twilio/inbound", search: "", db });
    expect(r.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a status callback is deduped on sid and status, and queued is acknowledged but not stored", async () => {
    const { db, rpc } = fakeDb();
    const search = `?d=c${ID}`;
    const delivered = { MessageSid: SID, MessageStatus: "delivered", MessagingServiceSid: MG };
    const a = signed("/api/webhooks/twilio/status", search, delivered);
    expect(await ingestTwilioWebhook({ kind: "status", ...a, pathname: "/api/webhooks/twilio/status", search, db })).toEqual({ status: 200 });
    expect((rpc.mock.calls[0] as unknown as [string, Record<string, unknown>])[1]).toMatchObject({ p_dedupe_key: `status:${SID}:delivered`, p_event_type: "sms.status" });

    const queued = signed("/api/webhooks/twilio/status", search, { ...delivered, MessageStatus: "queued" });
    expect(await ingestTwilioWebhook({ kind: "status", ...queued, pathname: "/api/webhooks/twilio/status", search, db })).toEqual({ status: 200 });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("a failed insert is a 500 so Twilio tries again", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { code: "XX000" } }));
    const params = { MessageSid: SID, MessagingServiceSid: MG, From: "+15125550142", Body: "hi" };
    const { rawBody, headers } = signed("/api/webhooks/twilio/inbound", "", params);
    const r = await ingestTwilioWebhook({ kind: "inbound", rawBody, headers, pathname: "/api/webhooks/twilio/inbound", search: "", db: { rpc } as unknown as SupabaseClient });
    expect(r.status).toBe(500);
  });

  it("without the token or the base URL it says not configured and stores nothing", async () => {
    vi.stubEnv("APP_BASE_URL", "");
    vi.unstubAllEnvs();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
    resetServerEnvForTests();
    const { db, rpc } = fakeDb();
    const r = await ingestTwilioWebhook({ kind: "inbound", rawBody: "", headers: new Headers({ "x-twilio-signature": "x" }), pathname: "/api/webhooks/twilio/inbound", search: "", db });
    expect(r.status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("the precheck refuses an unsigned or oversized request before the body is read", () => {
    expect(precheckTwilioWebhook(new Headers())?.status).toBe(401);
    expect(precheckTwilioWebhook(new Headers({ "x-twilio-signature": "x", "content-length": "999999" }))?.status).toBe(413);
    expect(precheckTwilioWebhook(new Headers({ "x-twilio-signature": "x", "content-length": "512" }))).toBeNull();
  });
});
