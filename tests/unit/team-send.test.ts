import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetServerEnvForTests } from "@/server/env";

/**
 * The one send path, with a fake database and a fake Auth mailer: a new address is invited, an existing one gets a
 * sign-in link, both to the invitation's own address, the same answer either way, and an unknown outcome is never
 * recorded as a failure (L-027). Nothing here touches a network.
 */
const rpc = vi.fn();
const invite = vi.fn();
const otp = vi.fn();
vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({ rpc: (...a: unknown[]) => rpc(...a), auth: { admin: { inviteUserByEmail: (...a: unknown[]) => invite(...a) } } }),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { signInWithOtp: (...a: unknown[]) => otp(...a) } }) }));

const { sendInvitationEmail, appBaseUrl } = await import("@/modules/team/send");
const { setInviteMailerForTests, mailErrorCode, inviteMailer } = await import("@/modules/team/mailer");

const ID = "11111111-1111-4111-8111-111111111111";
const calls: { kind: "invite" | "otp"; email: string; redirectTo: string }[] = [];
let mailResult: { ok: true } | { ok: false; code: "send_failed" | "rate_limited" | "invalid_address" } = { ok: true };
let mailThrows = false;

function claim(accountConfirmed: boolean) {
  rpc.mockImplementation(async (name: string) => {
    if (name === "invitation_send_target_service") return { data: { ok: true, email: "sam@synthetic.test", account_confirmed: accountConfirmed }, error: null };
    return { data: { ok: true }, error: null };
  });
}
const recorded = () => rpc.mock.calls.filter((c) => c[0] === "invitation_send_record_service").map((c) => (c[1] as { p_error: string | null }).p_error);

beforeEach(() => {
  rpc.mockReset();
  calls.length = 0;
  mailResult = { ok: true };
  mailThrows = false;
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
  vi.stubEnv("APP_ENV", "local");
  vi.stubEnv("APP_BASE_URL", "https://app.example.test");
  resetServerEnvForTests();
  setInviteMailerForTests({
    async inviteNew(email, redirectTo) {
      if (mailThrows) throw new Error("network");
      calls.push({ kind: "invite", email, redirectTo });
      return mailResult;
    },
    async signInExisting(email, redirectTo) {
      if (mailThrows) throw new Error("network");
      calls.push({ kind: "otp", email, redirectTo });
      return mailResult;
    },
  });
});

afterEach(() => {
  setInviteMailerForTests(null);
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});

describe("sendInvitationEmail", () => {
  it("a new address is invited, to the invitation's own address, with a link that carries the invitation id", async () => {
    claim(false);
    const r = await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 5 });
    expect(r).toEqual({ status: "done", state: "sent", error: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: "invite", email: "sam@synthetic.test" });
    const url = new URL(calls[0]!.redirectTo);
    expect(url.pathname).toBe("/auth/confirm");
    expect(url.searchParams.get("inv")).toBe(ID);
    expect(recorded()).toEqual([null]);
  });

  it("an address with an account gets a sign-in link, and the owner's answer is the same as for a new address", async () => {
    claim(true);
    const existing = await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 5 });
    expect(calls[0]?.kind).toBe("otp");
    claim(false);
    const fresh = await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 5 });
    expect(existing).toEqual(fresh);
  });

  it("asks the database for the target with the owner's business and the gap", async () => {
    claim(false);
    await sendInvitationEmail(ID, { tenantId: "tenant-a", minGapSeconds: 30 });
    expect(rpc).toHaveBeenCalledWith("invitation_send_target_service", { p_invitation_id: ID, p_tenant_id: "tenant-a", p_min_gap_seconds: 30 });
  });

  it("a refused send is recorded as failed with its code, and says so", async () => {
    claim(false);
    mailResult = { ok: false, code: "send_failed" };
    const r = await sendInvitationEmail(ID, { tenantId: null, minGapSeconds: 60 });
    expect(r).toEqual({ status: "done", state: "failed", error: "send_failed" });
    expect(recorded()).toEqual(["send_failed"]);
  });

  it("a mail call that throws is unknown and is NOT recorded as a failure or a success (L-027)", async () => {
    claim(false);
    mailThrows = true;
    const r = await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 5 });
    expect(r).toEqual({ status: "done", state: "unknown", error: null });
    expect(recorded()).toEqual([]);
  });

  it("a send that cannot be recorded is unknown, not sent", async () => {
    rpc.mockImplementation(async (name: string) =>
      name === "invitation_send_target_service"
        ? { data: { ok: true, email: "sam@synthetic.test", account_confirmed: false }, error: null }
        : { data: null, error: { message: "down" } },
    );
    const r = await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 5 });
    expect(r).toEqual({ status: "done", state: "unknown", error: null });
  });

  it("too soon, unknown and closed invitations send nothing", async () => {
    rpc.mockResolvedValue({ data: { error: "too_soon" }, error: null });
    expect(await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 30 })).toEqual({ status: "too_soon" });
    rpc.mockResolvedValue({ data: { error: "not_found" }, error: null });
    expect(await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 30 })).toEqual({ status: "not_found" });
    rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    expect(await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 30 })).toEqual({ status: "failed" });
    expect(calls).toHaveLength(0);
  });

  it("a hosted environment with no APP_BASE_URL records 'not configured' and sends nothing", async () => {
    vi.stubEnv("APP_ENV", "staging");
    vi.stubEnv("APP_BASE_URL", "");
    resetServerEnvForTests();
    claim(false);
    const r = await sendInvitationEmail(ID, { tenantId: "t", minGapSeconds: 5 });
    expect(r).toEqual({ status: "done", state: "failed", error: "not_configured" });
    expect(calls).toHaveLength(0);
  });
});

describe("appBaseUrl", () => {
  it("uses APP_BASE_URL without a trailing slash, the dev server locally, and nothing on a hosted environment without it", () => {
    vi.stubEnv("APP_BASE_URL", "https://app.example.test/");
    resetServerEnvForTests();
    expect(appBaseUrl()).toBe("https://app.example.test");
    vi.stubEnv("APP_BASE_URL", "");
    vi.stubEnv("APP_ENV", "local");
    resetServerEnvForTests();
    expect(appBaseUrl()).toBe("http://localhost:3000");
    vi.stubEnv("APP_ENV", "production");
    resetServerEnvForTests();
    expect(appBaseUrl()).toBeNull();
  });
});

describe("mailErrorCode", () => {
  it("maps Auth errors to the short list and never to success", () => {
    // A provider limit is a plain failure: it must not read differently from any other one.
    expect(mailErrorCode({ status: 429 })).toBe("send_failed");
    expect(mailErrorCode({ code: "over_email_send_rate_limit" })).toBe("send_failed");
    expect(mailErrorCode({ code: "email_exists" })).toBe("send_failed");
    expect(mailErrorCode({ code: "email_address_invalid" })).toBe("invalid_address");
    expect(mailErrorCode({ status: 500, code: "unexpected_failure" })).toBe("send_failed");
    expect(mailErrorCode({})).toBe("send_failed");
  });
});

describe("the real mailer", () => {
  it("never branches on a provider error: a failed invite is a send error, not a second call (the account fact came from SQL)", async () => {
    setInviteMailerForTests(null);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "synthetic-publishable");
    invite.mockResolvedValue({ error: { status: 422, code: "email_exists" } });
    const r = await inviteMailer().inviteNew("sam@synthetic.test", "http://localhost:3000/auth/confirm?next=%2Fjoin");
    expect(r).toEqual({ ok: false, code: "send_failed" });
    expect(otp).not.toHaveBeenCalled();
  });

  it("a 429 from the provider is recorded as a plain send failure", async () => {
    setInviteMailerForTests(null);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "synthetic-publishable");
    otp.mockResolvedValue({ error: { status: 429, code: "over_email_send_rate_limit" } });
    expect(await inviteMailer().signInExisting("sam@synthetic.test", "http://localhost:3000/auth/confirm")).toEqual({ ok: false, code: "send_failed" });
  });
});
