import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyStripeWebhook } from "@/integrations/stripe/verify";

// A synthetic signing secret and event. The signature is computed here with node:crypto, NOT with the SDK's own
// test helper, so the check proves the real wire format (L-003): v1 = HMAC-SHA256(secret, "<t>.<rawBody>") as hex.
const SECRET = "whsec_synthetic_test_secret_0001";

function body(): string {
  return JSON.stringify({
    id: "evt_synthetic_0001",
    object: "event",
    api_version: "2026-11-18.endive",
    created: 1_790_000_000,
    livemode: false,
    type: "invoice.paid",
    data: { object: { id: "in_synthetic_0001", object: "invoice" } },
  });
}

function sign(raw: string, secret: string, timestamp: number): string {
  const v1 = createHmac("sha256", secret).update(`${timestamp}.${raw}`, "utf8").digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

const now = () => Math.floor(Date.now() / 1000);

describe("verifyStripeWebhook", () => {
  it("a real HMAC over the raw body passes and the event is the signed one", () => {
    const raw = body();
    const result = verifyStripeWebhook(raw, new Headers({ "stripe-signature": sign(raw, SECRET, now()) }), SECRET);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.event.id).toBe("evt_synthetic_0001");
      expect(result.event.type).toBe("invoice.paid");
      expect(result.event.livemode).toBe(false);
    }
  });

  it("a re-serialized body fails (extra whitespace changes the signed bytes)", () => {
    const raw = body();
    const header = sign(raw, SECRET, now());
    const reserialized = JSON.stringify(JSON.parse(raw), null, 2);
    expect(verifyStripeWebhook(reserialized, new Headers({ "stripe-signature": header }), SECRET)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("a different secret fails", () => {
    const raw = body();
    const header = sign(raw, "whsec_some_other_secret", now());
    const result = verifyStripeWebhook(raw, new Headers({ "stripe-signature": header }), SECRET);
    expect(result).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("a signature older than the tolerance fails (replay)", () => {
    const raw = body();
    const header = sign(raw, SECRET, now() - 3600);
    const result = verifyStripeWebhook(raw, new Headers({ "stripe-signature": header }), SECRET);
    expect(result).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("a missing header is its own reason", () => {
    expect(verifyStripeWebhook(body(), new Headers(), SECRET)).toEqual({ ok: false, reason: "missing_signature" });
  });

  it("a tampered body fails even with the original header", () => {
    const raw = body();
    const header = sign(raw, SECRET, now());
    const tampered = raw.replace("invoice.paid", "invoice.void");
    expect(verifyStripeWebhook(tampered, new Headers({ "stripe-signature": header }), SECRET).ok).toBe(false);
  });
});
