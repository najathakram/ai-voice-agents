import { beforeEach, describe, expect, it, vi } from "vitest";

/** /welcome: the one landing for a confirmed person with no business. The database function decides; this route only follows its answer. */
const state = { sub: "00000000-0000-4000-8000-000000000001" as string | null, answer: null as unknown, rpcError: false, rpcCalls: 0, rows: [] as unknown[], readError: false, reads: [] as [string, unknown][] };
const cookieWrites: { name: string; value: string }[] = [];

class Redirected extends Error {
  constructor(public readonly to: string) {
    super(to);
  }
}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: (name: string, value: string) => cookieWrites.push({ name, value }) }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: state.sub ? { sub: state.sub } : null } }) },
    // The membership read: what the user's own client (RLS) can see, so a suspended business or an inactive row is simply absent.
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => {
          state.reads.push([`${table}.${col}`, val]);
          return q;
        },
        then: (ok: (v: unknown) => unknown) => ok(state.readError ? { data: null, error: { code: "XX000" } } : { data: state.rows, error: null }),
      };
      return q;
    },
    rpc: async () => {
      state.rpcCalls += 1;
      return state.rpcError ? { data: null, error: { code: "XX000" } } : { data: state.answer, error: null };
    },
  }),
}));

import { GET } from "@/app/welcome/route";

const TENANT = "11111111-1111-4111-8111-111111111111";

async function visit(): Promise<string> {
  try {
    await GET();
  } catch (e) {
    if (e instanceof Redirected) return e.to;
    throw e;
  }
  throw new Error("no redirect");
}

describe("GET /welcome", () => {
  beforeEach(() => {
    state.sub = "00000000-0000-4000-8000-000000000001";
    state.answer = null;
    state.rpcError = false;
    state.rpcCalls = 0;
    state.rows = [{ tenant_id: TENANT, tenants: { status: "active" } }];
    state.readError = false;
    state.reads = [];
    cookieWrites.length = 0;
  });

  it("no session goes to sign-in and comes back to /welcome, and the database is not asked", async () => {
    state.sub = null;
    expect(await visit()).toBe("/auth/login?next=%2Fwelcome");
    expect(state.rpcCalls).toBe(0);
  });

  it("ok sets the active business cookie and lands on /setup (not /billing)", async () => {
    state.answer = { ok: true, tenant_id: TENANT, created: true };
    expect(await visit()).toBe("/setup");
    expect(cookieWrites).toEqual([{ name: "active_tenant", value: TENANT }]);
  });

  it("the same answer again (a reload) lands on /setup again", async () => {
    state.answer = { ok: true, tenant_id: TENANT, created: false };
    expect(await visit()).toBe("/setup");
  });

  it("an active owner's membership is read for that business, that user and active rows only", async () => {
    state.answer = { ok: true, tenant_id: TENANT, created: true };
    await visit();
    expect(state.reads).toEqual([["memberships.tenant_id", TENANT], ["memberships.user_id", state.sub], ["memberships.active", true]]);
  });

  it("a suspended business or an inactive membership (no visible row) goes to the no-access page, not /setup, and sets no cookie", async () => {
    state.answer = { ok: true, tenant_id: TENANT, created: false };
    state.rows = [];
    expect(await visit()).toBe("/auth/error?reason=no_membership");
    state.rows = [{ tenant_id: TENANT, tenants: { status: "suspended" } }];
    expect(await visit()).toBe("/auth/error?reason=no_membership");
    state.rows = [{ tenant_id: TENANT, tenants: [] }];
    expect(await visit()).toBe("/auth/error?reason=no_membership");
    expect(cookieWrites).toEqual([]);
  });

  it("a failed membership read goes to the error page, never /setup", async () => {
    state.answer = { ok: true, tenant_id: TENANT, created: false };
    state.readError = true;
    expect(await visit()).toBe("/auth/error?reason=no_membership");
    expect(cookieWrites).toEqual([]);
  });

  it("invited goes to /join and sets no cookie", async () => {
    state.answer = { error: "invited" };
    expect(await visit()).toBe("/join");
    expect(cookieWrites).toEqual([]);
  });

  it("not_found, an unknown answer and a database error all go to the no-access page, with no cookie", async () => {
    for (const answer of [{ error: "not_found" }, { ok: true, tenant_id: "not-a-uuid" }, null, "x"]) {
      state.answer = answer;
      expect(await visit()).toBe("/auth/error?reason=no_membership");
    }
    state.rpcError = true;
    expect(await visit()).toBe("/auth/error?reason=no_membership");
    expect(cookieWrites).toEqual([]);
  });
});
