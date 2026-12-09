import { describe, expect, it } from "vitest";
import { MAX_WEBHOOK_BYTES, precheckPhonicWebhook } from "@/modules/calls/ingest";

describe("precheckPhonicWebhook (before reading the body)", () => {
  it("rejects requests without a signature header", () => {
    expect(precheckPhonicWebhook(new Headers())?.status).toBe(401);
  });
  it("rejects oversized requests by content-length", () => {
    const h = new Headers({ "svix-signature": "v1,x", "content-length": String(MAX_WEBHOOK_BYTES + 1) });
    expect(precheckPhonicWebhook(h)?.status).toBe(413);
  });
  it("lets signed, normal-size requests through to verification", () => {
    expect(precheckPhonicWebhook(new Headers({ "webhook-signature": "v1,x", "content-length": "2048" }))).toBeNull();
  });
});
