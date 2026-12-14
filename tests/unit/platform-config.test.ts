import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "@/server/crypto";
import { getConfig, invalidateConfig, platformSecretAad } from "@/server/config";
import { resetServerEnvForTests } from "@/server/env";

// getConfig: the environment plus the stored provider values. Synthetic keys only; the table is a fake that counts reads.
const KEY = randomBytes(32).toString("base64");
const db: { rows: { name: string; ciphertext: string; iv: string; auth_tag: string }[]; error: unknown; reads: number } = { rows: [], error: null, reads: 0 };
vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({
    from: () => ({
      select: async () => {
        db.reads += 1;
        return { data: db.error ? null : db.rows, error: db.error };
      },
    }),
  }),
}));

function stored(name: string, value: string, aadName = name, key = KEY) {
  const b = encryptToken(value, key, platformSecretAad(aadName));
  return { name, ciphertext: b.ciphertext, iv: b.iv, auth_tag: b.authTag };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
  vi.stubEnv("APP_ENV", "staging");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake_env");
  vi.stubEnv("PHONIC_WEBHOOK_SECRET", "whsec_fake_env");
  resetServerEnvForTests();
  invalidateConfig();
  Object.assign(db, { rows: [], error: null, reads: 0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});

describe("getConfig", () => {
  it("with the table empty it is exactly the environment", async () => {
    const c = await getConfig();
    expect(c.STRIPE_SECRET_KEY).toBe("sk_test_fake_env");
    expect(c.PHONIC_WEBHOOK_SECRET).toBe("whsec_fake_env");
    expect(c.APP_ENV).toBe("staging");
  });

  it("a stored value wins, the rest falls back to the environment", async () => {
    db.rows = [stored("STRIPE_SECRET_KEY", "sk_test_fake_stored")];
    const c = await getConfig();
    expect(c.STRIPE_SECRET_KEY).toBe("sk_test_fake_stored");
    expect(c.PHONIC_WEBHOOK_SECRET).toBe("whsec_fake_env");
  });

  it("a stored row can never change a value that stays in hosting", async () => {
    db.rows = [stored("APP_ENV", "production"), stored("TOKEN_ENCRYPTION_KEY", "x")];
    expect((await getConfig()).APP_ENV).toBe("staging");
  });

  it("is cached for 30 seconds, then read again", async () => {
    await getConfig();
    await getConfig();
    expect(db.reads).toBe(1);
    vi.setSystemTime(Date.now() + 29_999);
    await getConfig();
    expect(db.reads).toBe(1);
    vi.setSystemTime(Date.now() + 2);
    await getConfig();
    expect(db.reads).toBe(2);
  });

  it("invalidateConfig makes the next call read the new value", async () => {
    expect((await getConfig()).RESEND_API_KEY).toBeUndefined();
    db.rows = [stored("RESEND_API_KEY", "re_fake_new")];
    expect((await getConfig()).RESEND_API_KEY).toBeUndefined();
    invalidateConfig();
    expect((await getConfig()).RESEND_API_KEY).toBe("re_fake_new");
  });

  it("a read error throws and caches nothing (it never falls back to the environment)", async () => {
    db.error = { message: "down" };
    await expect(getConfig()).rejects.toThrow("config_read_failed");
    db.error = null;
    db.rows = [stored("STRIPE_SECRET_KEY", "sk_test_fake_stored")];
    expect((await getConfig()).STRIPE_SECRET_KEY).toBe("sk_test_fake_stored");
    expect(db.reads).toBe(2);
  });

  it.each([
    ["another row's name", () => stored("STRIPE_SECRET_KEY", "sk_test_fake_x", "RESEND_API_KEY")],
    ["another key", () => stored("STRIPE_SECRET_KEY", "sk_test_fake_x", "STRIPE_SECRET_KEY", randomBytes(32).toString("base64"))],
  ])("a blob that does not decrypt (%s) throws and caches nothing", async (_n, make) => {
    db.rows = [make()];
    await expect(getConfig()).rejects.toThrow("decrypt_failed");
    db.rows = [];
    expect((await getConfig()).STRIPE_SECRET_KEY).toBe("sk_test_fake_env");
  });

  it("a stored row with the key root missing throws instead of using the environment", async () => {
    db.rows = [stored("STRIPE_SECRET_KEY", "sk_test_fake_stored")];
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", undefined);
    resetServerEnvForTests();
    await expect(getConfig()).rejects.toThrow("key_missing");
  });

  it("a stored live Stripe key is refused outside production and allowed in production", async () => {
    db.rows = [stored("STRIPE_SECRET_KEY", "sk_live_fake_stored")];
    await expect(getConfig()).rejects.toThrow("Live Stripe key refused outside production");
    vi.stubEnv("APP_ENV", "production");
    resetServerEnvForTests();
    invalidateConfig();
    expect((await getConfig()).STRIPE_SECRET_KEY).toBe("sk_live_fake_stored");
  });
});
