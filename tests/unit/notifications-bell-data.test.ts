import { beforeEach, describe, expect, it, vi } from "vitest";

const ctx = {
  userId: "user-1",
  memberships: [],
  active: { tenantId: "tenant-1", role: "staff", tenant: { id: "tenant-1", slug: "t", name: "T", timezone: "America/Denver", status: "active" } },
};
const auth = { impl: async (): Promise<unknown> => ctx };
const data = { impl: async (): Promise<unknown> => ({ unread: 1, items: [] }), args: [] as unknown[] };
const userClient = { marker: "user-client" };

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => userClient }));
vi.mock("@/modules/tenancy/context", async () => {
  class AuthorizationError extends Error {
    constructor(public readonly reason: string) {
      super(reason);
    }
  }
  return { AuthorizationError, requireRoleNoPageCheck: async () => auth.impl() };
});
vi.mock("@/modules/notifications/queries", () => ({
  bellData: async (...args: unknown[]) => {
    data.args = args;
    return data.impl();
  },
}));

const { AuthorizationError } = await import("@/modules/tenancy/context");
const { loadBellData } = await import("@/modules/notifications/bell");

beforeEach(() => {
  auth.impl = async () => ctx;
  data.impl = async () => ({ unread: 1, items: [] });
  data.args = [];
});

describe("loadBellData", () => {
  it("reads the active business and the member's own id through the user's client", async () => {
    const r = await loadBellData();
    expect(r).toEqual({ status: 200, body: { ok: true, unread: 1, items: [], timeZone: "America/Denver", tenantId: "tenant-1" } });
    expect(data.args).toEqual([userClient, "tenant-1", "user-1", false]);
  });

  it.each(["unauthenticated", "no_membership", "forbidden"])("%s is 403 with no data", async (reason) => {
    auth.impl = async () => {
      throw new AuthorizationError(reason as never);
    };
    expect(await loadBellData()).toEqual({ status: 403, body: { ok: false } });
    expect(data.args).toEqual([]);
  });

  it("a failed lookup is 500, not 403, with no data", async () => {
    data.impl = async () => {
      throw new Error("notification lookup failed");
    };
    expect(await loadBellData()).toEqual({ status: 500, body: { ok: false } });
  });
});
