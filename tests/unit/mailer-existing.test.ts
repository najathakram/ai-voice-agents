import { beforeEach, describe, expect, it, vi } from "vitest";

const otp = vi.fn(async () => ({ error: null }));
const serviceClient = vi.fn(() => ({ auth: { signInWithOtp: otp } }));
const publicClient = vi.fn();
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: serviceClient }));
vi.mock("@supabase/supabase-js", () => ({ createClient: publicClient }));

beforeEach(() => vi.clearAllMocks());

describe("signInExisting", () => {
  it("sends the sign-in link through the service-role client and never builds a publishable-key client", async () => {
    const { inviteMailer } = await import("@/modules/team/mailer");
    const out = await inviteMailer().signInExisting("person@example.test", "https://app.example.test/x");
    expect(out).toEqual({ ok: true });
    expect(serviceClient).toHaveBeenCalledOnce();
    expect(otp).toHaveBeenCalledWith({ email: "person@example.test", options: { shouldCreateUser: false, emailRedirectTo: "https://app.example.test/x" } });
    expect(publicClient).not.toHaveBeenCalled();
  });
});
