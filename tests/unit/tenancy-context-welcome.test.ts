import { beforeEach, describe, expect, it, vi } from "vitest";

/** Where requireMembership sends a signed-in person who has no business (self sign-up: /welcome makes it). */
const state = { invitations: [] as unknown[], adminRow: false };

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
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/modules/team/queries", () => ({ loadMyInvitations: async () => state.invitations }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: "00000000-0000-4000-8000-000000000001" } } }) },
    from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [], error: null }) }) }) }),
    rpc: async () => ({ data: state.adminRow ? { admin_row: true } : null, error: null }),
  }),
}));

import { requireMembership } from "@/modules/tenancy/context";

async function destination(): Promise<string | null> {
  try {
    await requireMembership();
    return null;
  } catch (e) {
    if (e instanceof Redirected) return e.to;
    throw e;
  }
}

describe("requireMembership with no business", () => {
  beforeEach(() => {
    state.invitations = [];
    state.adminRow = false;
  });

  it("no membership, not an admin, no invitation: /welcome (not the no-access page)", async () => {
    expect(await destination()).toBe("/welcome");
  });

  it("a live invitation still goes to /join first", async () => {
    state.invitations = [{ id: "i", tenantName: "A", timezone: "UTC", role: "staff", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), expired: false }];
    expect(await destination()).toBe("/join");
  });
});
