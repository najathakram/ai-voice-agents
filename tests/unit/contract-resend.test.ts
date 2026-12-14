import type { Resend } from "resend";
import { describe, expect, it } from "vitest";
import { createResendEmail } from "@/integrations/email/resend";
import { contractFixture } from "../support/contract-fixture";

/** The adapter against Resend's own published shapes (tests/fixtures/contracts/resend). No network. */
const message = { to: "pat@synthetic.test", subject: "s", text: "t", html: "<p>t</p>", idempotencyKey: "k1" };
const send = (answer: unknown) =>
  createResendEmail({ apiKey: "re_synthetic", from: "Acme <onboarding@synthetic.test>", client: { emails: { send: async () => answer } } as unknown as Pick<Resend, "emails"> }).send(message);

describe("Resend POST /emails", () => {
  it("reads data.id from the documented response", async () => {
    const data = contractFixture<{ id: string }>("resend", "send-email-response");
    expect(await send({ data, error: null, headers: null })).toEqual({ kind: "sent", providerMessageId: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
  });

  it("sends the documented parameter names and the idempotency key", async () => {
    const calls: unknown[][] = [];
    const client = { emails: { send: async (...a: unknown[]) => (calls.push(a), { data: { id: "x" }, error: null, headers: null }) } } as unknown as Pick<Resend, "emails">;
    await createResendEmail({ apiKey: "re_synthetic", from: "Acme <onboarding@synthetic.test>", client }).send(message);
    expect(Object.keys(calls[0]![0] as object).sort()).toEqual(["from", "html", "subject", "text", "to"]);
    expect(calls[0]![1]).toMatchObject({ idempotencyKey: "k1" });
  });

  it("every error name on the errors page is retried or refused as its HTTP status says", async () => {
    const names = contractFixture<Array<{ name: string; statusCode: number; message: string }>>("resend", "error-names");
    for (const e of names) {
      // 429 and 5xx are "try again later"; 409 concurrent_idempotent_requests says retry after a short delay; the rest refuse this request.
      const retry = e.statusCode === 429 || e.statusCode >= 500 || e.name === "concurrent_idempotent_requests";
      expect(await send({ data: null, error: e, headers: null }), `${e.name} ${e.statusCode}`).toEqual({ kind: retry ? "retryable" : "rejected", code: e.name });
    }
  });
});
