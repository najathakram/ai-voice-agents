import { afterEach, describe, expect, it, vi } from "vitest";
import { resetServerEnvForTests, serverEnv } from "@/server/env";

afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});

describe("serverEnv", () => {
  it("reports missing variable names, never values", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(() => serverEnv()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("refuses a live Stripe key outside production", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
    vi.stubEnv("APP_ENV", "local");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_synthetic");
    expect(() => serverEnv()).toThrow(/Live Stripe key refused/);
  });

  it("accepts a local configuration", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
    vi.stubEnv("APP_ENV", "local");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_synthetic");
    expect(serverEnv().APP_ENV).toBe("local");
  });

  it("takes the platform alert address and treats an empty value as unset", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
    vi.stubEnv("PLATFORM_ALERT_EMAIL", "");
    expect(serverEnv().PLATFORM_ALERT_EMAIL).toBeUndefined();
    resetServerEnvForTests();
    vi.stubEnv("PLATFORM_ALERT_EMAIL", "admin@synthetic.test");
    expect(serverEnv().PLATFORM_ALERT_EMAIL).toBe("admin@synthetic.test");
  });
});
