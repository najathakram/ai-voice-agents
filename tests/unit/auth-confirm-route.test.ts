import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Q95 B7: a sign-up confirmation link opened a second time (a link works once) while the person is still signed in goes on to
// the welcome page like the first open did, not to "this link no longer works". Synthetic tokens; the client is a stub.
const verifyOtp = vi.fn();
const getClaims = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { verifyOtp, getClaims } }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { GET } from "@/app/auth/confirm/route";

const go = async (qs: string) => {
  try {
    await GET(new NextRequest(`https://app.example.test/auth/confirm?${qs}`));
  } catch (e) {
    return (e as Error).message.replace("REDIRECT:", "");
  }
  return "no redirect";
};
const INV = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  verifyOtp.mockReset().mockResolvedValue({ error: null });
  getClaims.mockReset().mockResolvedValue({ data: { claims: { sub: "u1" } } });
});

describe("/auth/confirm", () => {
  it("a good link goes on to next", async () => {
    expect(await go("token_hash=t&type=email&next=/welcome")).toBe("/welcome");
  });

  it("a second open of a sign-up link while still signed in goes on to next, not the error page", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "used" } });
    expect(await go("token_hash=t&type=email&next=/welcome")).toBe("/welcome");
  });

  it("a second open while signed out still says the link does not work", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "used" } });
    getClaims.mockResolvedValue({ data: null });
    expect(await go("token_hash=t&type=email&next=/welcome")).toBe("/auth/error?reason=link_invalid");
  });

  it.each(["recovery", "magiclink", "invite", "email_change"])("a refused %s link is never waved through, signed in or not", async (type) => {
    verifyOtp.mockResolvedValue({ error: { message: "used" } });
    expect(await go(`token_hash=t&type=${type}&next=/welcome`)).toBe("/auth/error?reason=link_invalid");
  });

  it("an invitation link (it carries inv) keeps the expired-link offer", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "expired" } });
    expect(await go(`token_hash=t&type=email&inv=${INV}`)).toBe(`/auth/error?reason=link_invalid&inv=${INV}`);
  });

  it("no token at all is the missing-link page", async () => {
    expect(await go("type=email")).toBe("/auth/error?reason=link_missing");
  });
});
