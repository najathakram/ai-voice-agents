import { readdirSync, readFileSync } from "node:fs";
import { generateVAPIDKeys } from "web-push";
import { describe, expect, it } from "vitest";
import { MANUAL_STEPS, PROVIDERS, fieldState, fieldStateText, hostingChecks, parseKeysStatus, providerChecks, saveMessage } from "@/modules/platform/keys-model";
import { pasteUrls } from "@/modules/platform/keys-urls";
import { runProviderTest, senderDomain, type Doer } from "@/modules/platform/secret-tests";

// The test mappers and the checklist rules. Fake values and a fake fetch: nothing here reaches a provider.
const reply =
  (status: number, json: unknown = {}): Doer =>
  async () => ({ status, json: async () => json });
const seen: { url: string; auth: string }[] = [];
const recording =
  (status: number, json: unknown = {}): Doer =>
  async (url, init) => {
    seen.push({ url, auth: init.headers.Authorization ?? "" });
    return { status, json: async () => json };
  };
const throws: Doer = async () => {
  throw new Error("socket hang up sk_test_fake1234");
};

describe("Stripe test", () => {
  const c = { STRIPE_SECRET_KEY: "sk_test_fake1234" };
  it("reads the account with the key and passes on 200", async () => {
    seen.length = 0;
    expect(await runProviderTest("stripe", c, recording(200))).toMatchObject({ ok: true, conclusive: true });
    expect(seen).toEqual([{ url: "https://api.stripe.com/v1/account", auth: "Bearer sk_test_fake1234" }]);
  });
  it.each([
    [401, false, true, "refused"],
    [403, false, true, "read access"],
    [429, false, false, "rate limiting"],
    [500, false, false, "status 500"],
  ])("status %i", async (status, ok, conclusive, words) => {
    const r = await runProviderTest("stripe", c, reply(status));
    expect([r.ok, r.conclusive]).toEqual([ok, conclusive]);
    expect(r.message).toContain(words);
  });
  it.each([
    ["sk_test_fake1234", "production"],
    ["rk_test_fake1234", "production"],
    ["rk_live_fake1234", "staging"],
  ])("%s on %s is refused with the save words, without a call", async (key, appEnv) => {
    seen.length = 0;
    const r = await runProviderTest("stripe", { STRIPE_SECRET_KEY: key, APP_ENV: appEnv }, recording(200));
    expect(r).toEqual({ ok: false, conclusive: true, message: saveMessage("stripe_key") });
    expect(seen).toEqual([]);
  });
  it.each([
    ["sk_live_fake1234", "production"],
    ["sk_test_fake1234", "staging"],
    ["rk_test_fake1234", "local"],
  ])("%s on %s is tried as before", async (key, appEnv) => {
    seen.length = 0;
    expect((await runProviderTest("stripe", { STRIPE_SECRET_KEY: key, APP_ENV: appEnv }, recording(200))).ok).toBe(true);
    expect(seen).toHaveLength(1);
  });
  it("a missing key fails without a call", async () => {
    expect((await runProviderTest("stripe", {}, throws)).message).toContain("not set");
  });
  it("a network error is inconclusive and never echoes the key or the error", async () => {
    const r = await runProviderTest("stripe", c, throws);
    expect(r).toMatchObject({ ok: false, conclusive: false });
    expect(r.message).not.toContain("sk_test");
    expect(r.message).not.toContain("hang up");
  });
});

describe("Twilio test", () => {
  const c = { TWILIO_ACCOUNT_SID: "ACfake1234", TWILIO_AUTH_TOKEN: "tokfake1234" };
  it("reads the account with Basic auth", async () => {
    seen.length = 0;
    expect((await runProviderTest("twilio", c, recording(200, { status: "active" }))).ok).toBe(true);
    expect(seen[0]!.url).toBe("https://api.twilio.com/2010-04-01/Accounts/ACfake1234.json");
    expect(seen[0]!.auth).toBe(`Basic ${Buffer.from("ACfake1234:tokfake1234").toString("base64")}`);
  });
  it("a suspended account fails and says why", async () => {
    expect((await runProviderTest("twilio", c, reply(200, { status: "suspended" }))).message).toContain("suspended");
  });
  it("401 and 404 are told apart; one half of the pair fails without a call", async () => {
    expect((await runProviderTest("twilio", c, reply(401))).message).toContain("refused");
    expect((await runProviderTest("twilio", c, reply(404))).message).toContain("does not know");
    expect((await runProviderTest("twilio", { TWILIO_ACCOUNT_SID: "ACfake1234" }, throws)).message).toContain("both be set");
  });
});

describe("Phonic test", () => {
  it("lists agents with the key", async () => {
    seen.length = 0;
    expect((await runProviderTest("phonic", { PHONIC_API_KEY: "pk_fake1234" }, recording(200, { agents: [] }))).ok).toBe(true);
    expect(seen).toEqual([{ url: "https://api.phonic.ai/v1/agents", auth: "Bearer pk_fake1234" }]);
  });
  it("401 and 403 are a refusal", async () => {
    for (const s of [401, 403]) expect((await runProviderTest("phonic", { PHONIC_API_KEY: "x" }, reply(s))).ok).toBe(false);
  });
});

describe("Google test (format only, no call)", () => {
  const good = { GOOGLE_CLIENT_ID: "123-abc.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "s", keyRootValid: true };
  it("passes good values without calling anything", async () => {
    expect((await runProviderTest("google", good, throws)).ok).toBe(true);
  });
  it("names every problem", async () => {
    const r = await runProviderTest("google", { GOOGLE_CLIENT_ID: "e2e-client.example" }, throws);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("client ID");
    expect(r.message).toContain("client secret");
    expect(r.message).toContain("TOKEN_ENCRYPTION_KEY");
  });
});

describe("Resend test", () => {
  const c = { RESEND_API_KEY: "re_fake1234", EMAIL_FROM: "oiee <hello@Mail.Example.com>" };
  it("passes when the sender domain is verified", async () => {
    const r = await runProviderTest("resend", c, reply(200, { data: [{ name: "mail.example.com", status: "verified" }] }));
    expect(r).toMatchObject({ ok: true, conclusive: true });
    expect(r.message).toContain("mail.example.com is verified");
  });
  it("fails when the domain is pending or not listed", async () => {
    expect((await runProviderTest("resend", c, reply(200, { data: [{ name: "mail.example.com", status: "pending" }] }))).message).toContain("not verified yet");
    expect((await runProviderTest("resend", c, reply(200, { data: [] }))).message).toContain("not one of your Resend domains");
  });
  it("a missing sender address fails even with a good key", async () => {
    expect((await runProviderTest("resend", { RESEND_API_KEY: "re_x" }, reply(200, { data: [] }))).message).toContain("sender address is not set");
  });
  it("restricted_api_key means valid and send-only", async () => {
    const r = await runProviderTest("resend", c, reply(401, { name: "restricted_api_key" }));
    expect(r).toMatchObject({ ok: true, conclusive: true });
    expect(r.message).toContain("send-only");
  });
  it("a bad key is refused", async () => {
    expect((await runProviderTest("resend", c, reply(401, { name: "invalid_api_key" }))).ok).toBe(false);
  });
});

describe("Push alerts card (webpush, no network)", () => {
  const good = generateVAPIDKeys().privateKey;
  const throwing: Doer = async () => {
    throw new Error("the test must not call out");
  };
  it("holds one field, VAPID_PRIVATE_KEY, and says what changing it does", () => {
    const card = PROVIDERS.find((p) => p.id === "webpush")!;
    expect(card.label).toBe("Push alerts");
    expect(card.fields.map((f) => f.name)).toEqual(["VAPID_PRIVATE_KEY"]);
    expect(card.fields[0]!.hint).toBe("Changing this key turns push alerts off on every device until each person turns them on again.");
  });
  it("passes a valid key without a call, and fails a malformed or missing one", async () => {
    expect(await runProviderTest("webpush", { VAPID_PRIVATE_KEY: good }, throwing)).toMatchObject({ ok: true, conclusive: true });
    for (const key of ["not-a-key", good.slice(0, 20), undefined]) {
      const r = await runProviderTest("webpush", { VAPID_PRIVATE_KEY: key }, throwing);
      expect(r).toMatchObject({ ok: false, conclusive: true });
      expect(r.message).not.toContain(String(key));
    }
  });
});

it("senderDomain reads both address shapes", () => {
  expect(senderDomain("A <a@B.com>")).toBe("b.com");
  expect(senderDomain("a@b.com")).toBe("b.com");
  expect(senderDomain("nonsense")).toBeNull();
  expect(senderDomain(undefined)).toBeNull();
});

describe("status, field lines and checklist", () => {
  const status = parseKeysStatus({
    ok: true,
    secrets: [{ name: "STRIPE_SECRET_KEY", last4: "1234", updated_at: "2026-12-14T15:04:00Z", updated_by_email: "a@x.test" }],
    tests: [{ provider: "stripe", ok: true, at: "2026-12-14T15:05:00Z" }],
  })!;
  const hosting = (n: string) => n === "GOOGLE_CLIENT_ID";
  it("parses the status answer, and refuses anything else", () => {
    expect(status.secrets[0]).toMatchObject({ name: "STRIPE_SECRET_KEY", by: "a@x.test" });
    expect(parseKeysStatus({ error: "not_found" })).toBeNull();
    expect(parseKeysStatus(null)).toBeNull();
  });
  it("the three field lines; a stored value wins over hosting", () => {
    expect(fieldStateText(fieldState("STRIPE_SECRET_KEY", status, () => true))).toBe("Set · ends 1234 by a@x.test on Dec 14, 3:04 PM UTC");
    expect(fieldStateText(fieldState("GOOGLE_CLIENT_ID", status, hosting))).toBe("Set in hosting");
    expect(fieldStateText(fieldState("PHONIC_API_KEY", status, hosting))).toBe("Not set");
  });
  it("a provider is done only when every value is set and the last test passed", () => {
    const lines = providerChecks(status, hosting);
    expect(lines.find((l) => l.label === "Stripe")).toMatchObject({ state: "todo", detail: expect.stringContaining("1 of 2") });
    const both = providerChecks(status, (n) => n === "STRIPE_WEBHOOK_SECRET");
    expect(both.find((l) => l.label === "Stripe")).toMatchObject({ state: "ok" });
    expect(providerChecks({ ...status, tests: [] }, (n) => n === "STRIPE_WEBHOOK_SECRET").find((l) => l.label === "Stripe")?.detail).toBe("Set, not tested yet");
    expect(providerChecks({ ...status, tests: [{ provider: "stripe", ok: false, at: "2026-12-14T15:05:00Z" }] }, (n) => n === "STRIPE_WEBHOOK_SECRET").find((l) => l.label === "Stripe")?.state).toBe("todo");
  });
  it("hosting lines say what is missing", () => {
    const h = { appEnv: "staging", textsLive: undefined, appBaseUrl: undefined, keyRootValid: false, jobSecretSet: false, alertEmailSet: true };
    expect(hostingChecks(h).map((l) => `${l.label}:${l.state}`)).toEqual(["APP_BASE_URL:todo", "TOKEN_ENCRYPTION_KEY:todo", "JOB_RUNNER_SECRET:todo", "PLATFORM_ALERT_EMAIL:ok"]);
  });
  it("the paste addresses come from APP_BASE_URL (no double slash), or are withheld", () => {
    expect(pasteUrls(undefined)).toBeNull();
    expect(pasteUrls("https://app.oiee.io/")!.map((u) => u.url)).toEqual([
      "https://app.oiee.io/api/webhooks/stripe",
      "https://app.oiee.io/api/webhooks/phonic",
      "https://app.oiee.io/api/webhooks/twilio/inbound",
      "https://app.oiee.io/api/integrations/google/callback",
    ]);
    expect(pasteUrls("http://example.com")![3]!.url).toContain("needs an https");
  });
  it("refusal words never carry a value", () => {
    for (const r of ["empty", "stripe_key", "format", "key_root", "not_found", "failed"] as const) expect(saveMessage(r)).not.toMatch(/sk_(test|live)_[a-z0-9]{4}/);
  });
});

// Q134: the screen once named a secret the scheduled jobs never read, so following it left every job doing nothing.
it("the Vault step names the two secrets the latest job_invoke reads", () => {
  const dir = "supabase/migrations";
  const jobInvoke = readdirSync(dir).sort().map((f) => readFileSync(`${dir}/${f}`, "utf8")).filter((sql) => sql.includes("function public.job_invoke")).at(-1)!;
  const names = [...new Set(jobInvoke.match(/\boiee_job_[a-z_]+/g))].sort();
  expect(names).toEqual(["oiee_job_base_url", "oiee_job_runner_secret"]);
  const step = MANUAL_STEPS.find((s) => s.startsWith("Vault job secrets"))!;
  for (const name of names) expect(step).toContain(name);
});
