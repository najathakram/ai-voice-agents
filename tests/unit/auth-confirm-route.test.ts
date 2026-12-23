import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Opening an email link only shows a button; pressing it (a POST) uses the link. Synthetic tokens; the client is a stub.
// Q95 B7: a sign-up link used a second time while the person is still signed in goes on like the first time did.
const verifyOtp = vi.fn();
const getClaims = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { verifyOtp, getClaims } }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { GET, POST } from "@/app/auth/confirm/route";

const ORIGIN = "https://app.example.test";
const INV = "11111111-1111-4111-8111-111111111111";
const USED = { code: "otp_expired", message: "used" };

/** A redirect comes back as its address, anything else as the response. */
const outcome = async (run: () => unknown) => {
  try {
    return (await run()) as Response;
  } catch (e) {
    return (e as Error).message.replace("REDIRECT:", "");
  }
};
const url = (qs: string) => `${ORIGIN}/auth/confirm?${qs}`;
const open = (qs: string) => outcome(() => GET(new NextRequest(url(qs))));
const go = (qs: string, headers: Record<string, string> = { origin: ORIGIN }) =>
  outcome(() => POST(new NextRequest(url(qs), { method: "POST", headers })));

beforeEach(() => {
  verifyOtp.mockReset().mockResolvedValue({ error: null });
  getClaims.mockReset().mockResolvedValue({ data: { claims: { sub: "u1" } } });
});

describe("/auth/confirm", () => {
  it("opening a good link shows the button and does not use the link", async () => {
    const page = await open("token_hash=tok-abc123&type=email&next=/welcome");
    expect(verifyOtp).not.toHaveBeenCalled();
    const res = page as Response;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain('method="post"');
    expect(html).not.toContain("tok-abc123");
    expect(html).not.toContain("welcome");
  });

  it("opening an incomplete link says so at once", async () => {
    expect(await open("type=email")).toBe("/auth/error?reason=link_missing");
    expect(await go("type=email")).toBe("/auth/error?reason=link_missing");
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("pressing Continue uses the link once and goes to next", async () => {
    expect(await go("token_hash=t&type=email&next=/welcome")).toBe("/welcome");
    expect(verifyOtp).toHaveBeenCalledTimes(1);
    expect(verifyOtp).toHaveBeenCalledWith({ type: "email", token_hash: "t" });
  });

  it("a reset link goes to the new password page whatever next says", async () => {
    expect(await go("token_hash=t&type=recovery&next=/calls")).toBe("/auth/update-password");
  });

  it("a post from another site, or with Origin null, never uses the link", async () => {
    for (const origin of ["https://other.example.test", "null"]) {
      expect(await go("token_hash=t&type=email&next=/welcome", { origin })).toBe("/auth/error?reason=try_again");
    }
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(await go("token_hash=t&type=email&next=/welcome", {})).toBe("/welcome");
  });

  it.each([
    { status: 429, code: "over_request_rate_limit", message: "slow down" },
    { status: 503, code: "unexpected_failure", message: "down" },
    { message: "fetch failed" },
  ])("an outage or a limit is not called a used link ($message)", async (error) => {
    verifyOtp.mockResolvedValue({ error });
    expect(await go(`token_hash=t&type=email&inv=${INV}`)).toBe("/auth/error?reason=try_again");
  });

  it("a second open of a sign-up link while still signed in goes on to next, not the error page", async () => {
    verifyOtp.mockResolvedValue({ error: USED });
    expect(await go("token_hash=t&type=email&next=/welcome")).toBe("/welcome");
  });

  it("a second open while signed out still says the link does not work", async () => {
    verifyOtp.mockResolvedValue({ error: USED });
    getClaims.mockResolvedValue({ data: null });
    expect(await go("token_hash=t&type=email&next=/welcome")).toBe("/auth/error?reason=link_invalid");
  });

  it("a used reset link offers a new one", async () => {
    verifyOtp.mockResolvedValue({ error: USED });
    expect(await go("token_hash=t&type=recovery")).toBe("/auth/error?reason=reset_invalid");
  });

  it.each(["magiclink", "invite", "email_change"])("a refused %s link is never waved through, signed in or not", async (type) => {
    verifyOtp.mockResolvedValue({ error: USED });
    expect(await go(`token_hash=t&type=${type}&next=/welcome`)).toBe("/auth/error?reason=link_invalid");
  });

  it("an invitation link (it carries inv) keeps the expired-link offer", async () => {
    verifyOtp.mockResolvedValue({ error: USED });
    expect(await go(`token_hash=t&type=email&inv=${INV}`)).toBe(`/auth/error?reason=link_invalid&inv=${INV}`);
  });

  it("recovery.html links to our page with the hash and the type", () => {
    const href = /href="([^"]+)"/.exec(readFileSync("supabase/templates/recovery.html", "utf8"))?.[1] ?? "";
    const [address, query] = href.split("?");
    expect(address).toBe("{{ .SiteURL }}/auth/confirm");
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({ token_hash: "{{ .TokenHash }}", type: "recovery" });
  });
});
