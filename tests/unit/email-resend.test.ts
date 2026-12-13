import { afterEach, describe, expect, it, vi } from "vitest";
import { createResendEmail } from "@/integrations/email/resend";
import { renderEmail } from "@/modules/notifications/templates";
import { NOTIFICATION_KINDS } from "@/modules/notifications/types";

const message = { to: "owner@synthetic.test", subject: "S", text: "T", html: "<p>T</p>", idempotencyKey: "9d3c1f2e-0000-4000-8000-000000000001" };

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function stubFetch(...answers: Array<Response | "throw">) {
  const seen: Seen[] = [];
  const queue = [...answers];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), method: String(init.method), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
      const next = queue.shift();
      if (!next) throw new Error("unscripted request");
      if (next === "throw") throw new TypeError("fetch failed");
      return next;
    }),
  );
  return seen;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const make = () => createResendEmail({ apiKey: "re_synthetic_key", from: "oiee <alerts@example.test>" });

afterEach(() => vi.unstubAllGlobals());

describe("Resend adapter request shape (provider-contracts section 8)", () => {
  it("Idempotency-Key equals delivery id; no tracking options set", async () => {
    const seen = stubFetch(json(200, { id: "re_msg_1" }));
    const out = await make().send(message);
    expect(out).toEqual({ kind: "sent", providerMessageId: "re_msg_1" });
    const call = seen[0]!;
    expect(call.url).toBe("https://api.resend.com/emails");
    expect(call.method).toBe("POST");
    expect(call.headers.get("idempotency-key")).toBe(message.idempotencyKey);
    expect(call.headers.get("authorization")).toBe("Bearer re_synthetic_key");
    expect(Object.keys(call.body).sort()).toEqual(["from", "html", "subject", "text", "to"]);
    expect(JSON.stringify(call.body)).not.toMatch(/track/i);
    expect(call.body.from).toBe("oiee <alerts@example.test>");
  });

  it("with no key or no sender it says not configured and calls nothing", async () => {
    const seen = stubFetch();
    expect(await createResendEmail({ apiKey: undefined, from: "x <a@b.test>" }).send(message)).toEqual({ kind: "not_configured" });
    expect(await createResendEmail({ apiKey: "re_x", from: undefined }).send(message)).toEqual({ kind: "not_configured" });
    expect(createResendEmail({ apiKey: undefined, from: undefined }).configured()).toBe(false);
    expect(seen).toHaveLength(0);
  });

  it("classifies by the documented error name: rate limits retry, a bad request is rejected", async () => {
    stubFetch(json(429, { name: "rate_limit_exceeded", statusCode: 429, message: "m" }), json(422, { name: "invalid_parameter", statusCode: 422, message: "m" }), json(409, { name: "invalid_idempotent_request", message: "m" }));
    expect(await make().send(message)).toEqual({ kind: "retryable", code: "rate_limit_exceeded" });
    expect(await make().send(message)).toEqual({ kind: "rejected", code: "invalid_parameter" });
    expect(await make().send(message)).toEqual({ kind: "rejected", code: "invalid_idempotent_request" });
  });

  it("an unknown error name is retryable on 5xx and a network failure is retryable, never thrown", async () => {
    stubFetch(json(503, { name: "something_new", statusCode: 503, message: "m" }), "throw", json(500, "not json"));
    expect(await make().send(message)).toEqual({ kind: "retryable", code: "something_new" });
    expect((await make().send(message)).kind).toBe("retryable"); // the SDK reports a dropped connection as application_error
    expect((await make().send(message)).kind).toBe("retryable");
  });
});

describe("Resend adapter unknown error names (S4-F1)", () => {
  it("an unlisted name is retryable whatever its status, and a retry reuses the same idempotency key", async () => {
    const seen = stubFetch(json(400, { name: "brand_new_error", statusCode: 400, message: "m" }), json(404, { name: "other_new_error", statusCode: 404, message: "m" }), json(200, { id: "re_msg_3" }));
    expect(await make().send(message)).toEqual({ kind: "retryable", code: "brand_new_error" });
    expect(await make().send(message)).toEqual({ kind: "retryable", code: "other_new_error" });
    expect(await make().send(message)).toEqual({ kind: "sent", providerMessageId: "re_msg_3" });
    expect(new Set(seen.map((s) => s.headers.get("idempotency-key")))).toEqual(new Set([message.idempotencyKey]));
  });

  it("every listed permanent name stays rejected, even on a 5xx", async () => {
    const names = ["validation_error", "missing_api_key", "restricted_api_key", "invalid_api_key", "invalid_idempotency_key", "invalid_idempotent_request", "invalid_from_address", "invalid_parameter", "missing_required_field", "invalid_attachment", "invalid_access", "invalid_permission", "suspended_api_key", "not_found"];
    stubFetch(...names.map((name) => json(500, { name, statusCode: 500, message: "m" })));
    for (const name of names) expect(await make().send(message)).toEqual({ kind: "rejected", code: name });
  });
});

describe("Resend adapter timeout", () => {
  afterEach(() => vi.useRealTimers());

  it("a send that never answers is retryable after 15 seconds, and no timer is left behind", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))),
      ),
    );
    const pending = make().send(message);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ kind: "retryable", code: "timeout" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a quick answer clears the timer", async () => {
    vi.useFakeTimers();
    stubFetch(json(200, { id: "re_msg_2" }));
    expect((await make().send(message)).kind).toBe("sent");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("email templates", () => {
  it("every kind has a plain subject; no caller details in emails except the urgent number", () => {
    for (const kind of NOTIFICATION_KINDS) {
      const mail = renderEmail(kind, { businessName: "Northside Plumbing", link: "https://app.example.test/notifications", firstName: "Pat", callbackE164: "+15125550142" });
      const words = `${mail.subject}\n${mail.text}`.replace(/https?:\/\/\S+/g, "");
      expect(words).not.toMatch(/[–—]/);
      expect(words).not.toMatch(/\$|\bdollars?\b/i);
      if (kind === "urgent_call") {
        expect(mail.text).toContain("(512) 555-0142");
        expect(mail.html).toContain('href="tel:+15125550142"');
      } else {
        expect(words).not.toMatch(/\d{3}[\s).-]*\d{3}[\s.-]*\d{4}/);
        expect(mail.html).not.toContain("tel:");
      }
      expect(mail.subject.length).toBeGreaterThan(10);
    }
  });

  it("escapes the business name in html", () => {
    expect(renderEmail("new_job", { businessName: "A <b>&</b> Co", link: null }).html).toContain("A &lt;b&gt;&amp;&lt;/b&gt; Co");
  });
});
