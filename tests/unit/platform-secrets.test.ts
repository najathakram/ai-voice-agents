import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearSecret, saveSecret } from "@/modules/platform/secrets";
import { platformSecretAad } from "@/server/config";
import { decryptToken } from "@/server/crypto";

// saveSecret's refusals and what it sends the database. Fake values only; the "database" is a recording stub.
const invalidate = vi.hoisted(() => vi.fn());
vi.mock("@/server/config", async (orig) => ({ ...(await orig<typeof import("@/server/config")>()), invalidateConfig: invalidate }));

const KEY = randomBytes(32).toString("base64");
const staging = { APP_ENV: "staging" as const, TOKEN_ENCRYPTION_KEY: KEY };
const answer: { data: unknown; error: unknown } = { data: { ok: true }, error: null };
const rpc = vi.fn<(fn: string, args: Record<string, unknown>) => Promise<typeof answer>>(async () => answer);
const db = { rpc } as unknown as Parameters<typeof saveSecret>[0];

beforeEach(() => {
  rpc.mockClear();
  invalidate.mockClear();
  Object.assign(answer, { data: { ok: true }, error: null });
});

describe("saveSecret refusals (nothing is sent, nothing is cached away)", () => {
  it.each([
    ["an unknown name", "APP_ENV", "production", "unknown_name", staging],
    ["a name that stays in hosting", "TOKEN_ENCRYPTION_KEY", "abc", "unknown_name", staging],
    ["an empty value", "RESEND_API_KEY", "  \n", "empty", staging],
    ["a live Stripe key outside production", "STRIPE_SECRET_KEY", "sk_live_fake1234", "stripe_key", staging],
    ["a restricted live key outside production", "STRIPE_SECRET_KEY", "rk_live_fake1234", "stripe_key", staging],
    ["a Stripe value of an unknown shape", "STRIPE_SECRET_KEY", "pk_test_fake1234", "stripe_key", staging],
    ["a test Stripe key in production", "STRIPE_SECRET_KEY", "sk_test_fake1234", "stripe_key", { ...staging, APP_ENV: "production" as const }],
    ["a Stripe webhook secret without whsec_", "STRIPE_WEBHOOK_SECRET", "sk_test_fake1234", "format", staging],
    ["a Phonic webhook secret without whsec_", "PHONIC_WEBHOOK_SECRET", "fake1234", "format", staging],
    ["an Account SID without AC (an Auth token pasted in the SID field)", "TWILIO_ACCOUNT_SID", "0123456789abcdef0123456789abcdef", "format", staging],
    ["a Messaging Service id without MG", "TWILIO_PLATFORM_MESSAGING_SERVICE_SID", "AC00000000", "format", staging],
    ["a push key that is not 32 bytes of URL-safe base64", "VAPID_PRIVATE_KEY", "abc", "format", staging],
    ["no key root in hosting", "RESEND_API_KEY", "re_fake1234", "key_root", { ...staging, TOKEN_ENCRYPTION_KEY: undefined }],
    ["a key root that is not 32 bytes", "RESEND_API_KEY", "re_fake1234", "key_root", { ...staging, TOKEN_ENCRYPTION_KEY: "c2hvcnQ=" }],
  ])("%s", async (_label, name, value, reason, env) => {
    expect(await saveSecret(db, name, value, env)).toEqual({ ok: false, reason });
    expect(rpc).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("a live Stripe key is accepted in production", async () => {
    expect(await saveSecret(db, "STRIPE_SECRET_KEY", "sk_live_fake1234", { ...staging, APP_ENV: "production" })).toEqual({ ok: true, last4: "1234" });
  });
});

describe("saveSecret Account SID", () => {
  it("accepts a SID that starts with AC", async () => {
    expect(await saveSecret(db, "TWILIO_ACCOUNT_SID", "ACfake0000001234", staging)).toEqual({ ok: true, last4: "1234" });
  });
});

describe("clearSecret", () => {
  it("clears by name through the admin function and drops the cached config", async () => {
    expect(await clearSecret(db, "TWILIO_ACCOUNT_SID")).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith("platform_secret_clear", { p_name: "TWILIO_ACCOUNT_SID" });
    expect(invalidate).toHaveBeenCalledOnce();
  });
  it("refuses a name that is not a stored value without calling the database", async () => {
    expect(await clearSecret(db, "APP_ENV")).toEqual({ ok: false, reason: "unknown_name" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([
    ["not an admin", { data: { error: "not_found" }, error: null }, "not_found"],
    ["a database error", { data: null, error: { message: "boom" } }, "failed"],
    ["an unreadable answer", { data: null, error: null }, "failed"],
  ])("%s leaves the cache alone", async (_l, a, reason) => {
    Object.assign(answer, a);
    expect(await clearSecret(db, "TWILIO_ACCOUNT_SID")).toEqual({ ok: false, reason });
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("saveSecret", () => {
  it("sends only ciphertext and the last four, and the blob decrypts for its own name only", async () => {
    const result = await saveSecret(db, "STRIPE_SECRET_KEY", " sk_test_fake_abcd \n", staging);
    expect(result).toEqual({ ok: true, last4: "abcd" });
    const [fn, args] = rpc.mock.calls[0] as unknown as [string, Record<string, string | undefined>];
    expect(fn).toBe("platform_secret_set");
    expect(JSON.stringify(args)).not.toContain("sk_test_fake");
    expect(args.p_last4).toBe("abcd");
    const blob = { ciphertext: args.p_ciphertext!, iv: args.p_iv!, authTag: args.p_auth_tag! };
    expect(decryptToken(blob, KEY, platformSecretAad("STRIPE_SECRET_KEY"))).toBe("sk_test_fake_abcd");
    expect(() => decryptToken(blob, KEY, platformSecretAad("RESEND_API_KEY"))).toThrow("decrypt_failed");
    expect(invalidate).toHaveBeenCalledOnce();
  });

  it("does not echo the value in any answer, refused or not", async () => {
    Object.assign(answer, { data: { error: "not_found" } });
    const refused = await saveSecret(db, "RESEND_API_KEY", "re_fake_secretvalue", staging);
    expect(refused).toEqual({ ok: false, reason: "not_found" });
    expect(JSON.stringify(refused)).not.toContain("secretvalue");
    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each([
    ["a database error", { data: null, error: { message: "boom" } }],
    ["an unreadable answer", { data: null, error: null }],
    ["invalid", { data: { error: "invalid" }, error: null }],
  ])("%s is a plain failure and the cache stays", async (_l, a) => {
    Object.assign(answer, a);
    expect(await saveSecret(db, "EMAIL_FROM", "Oiee <hello@example.test>", staging)).toEqual({ ok: false, reason: "failed" });
    expect(invalidate).not.toHaveBeenCalled();
  });
});
