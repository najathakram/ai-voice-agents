import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// F3 (sign-up gate): /welcome writes the sign-up ticket only while SITE_SIGNUP_OPEN is on, and always before the database
// function that makes the business. Closed: no ticket, so the function (which refuses without one) makes nothing, while an
// invited person is still sent to /join. Synthetic ids; both clients are stubs.
const SUB = "11111111-1111-4111-8111-111111111111";
const TENANT = "22222222-2222-4222-8222-222222222222";
const calls: string[] = [];
let answer: unknown;
const userClient = {
  auth: { getClaims: async () => ({ data: { claims: { sub: SUB } } }) },
  rpc: async (name: string) => {
    calls.push(`user:${name}`);
    return { data: answer, error: null };
  },
  from: () => {
    const q = { select: () => q, eq: () => q, then: (ok: (v: unknown) => void) => ok({ data: [{ tenant_id: TENANT, tenants: { status: "onboarding" } }], error: null }) };
    return q;
  },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => userClient }));
vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({
    rpc: async (name: string, args: unknown) => {
      calls.push(`service:${name}:${JSON.stringify(args)}`);
      return { error: null };
    },
  }),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

async function welcome(flag: string) {
  vi.resetModules();
  vi.stubEnv("SITE_SIGNUP_OPEN", flag);
  const { GET } = await import("@/app/welcome/route");
  try {
    await GET();
  } catch (e) {
    return (e as Error).message.replace("REDIRECT:", "");
  }
  return "no redirect";
}

beforeEach(() => {
  calls.length = 0;
  answer = { ok: true, tenant_id: TENANT, created: true };
});
afterEach(() => vi.unstubAllEnvs());

describe("/welcome and the sign-up flag", () => {
  it("closed: writes no ticket, and a refused answer goes to the no-access page", async () => {
    answer = { error: "not_found" };
    expect(await welcome("")).toBe("/auth/error?reason=no_membership");
    expect(calls).toEqual(["user:signup_create_business"]);
  });
  it("closed: an invited person still goes to /join", async () => {
    answer = { error: "invited" };
    expect(await welcome("")).toBe("/join");
    expect(calls).toEqual(["user:signup_create_business"]);
  });
  it("open: writes the ticket for the verified user first, then asks the function", async () => {
    expect(await welcome("true")).toBe("/setup");
    expect(calls).toEqual([`service:signup_allow_service:${JSON.stringify({ p_user_id: SUB })}`, "user:signup_create_business"]);
  });
});
