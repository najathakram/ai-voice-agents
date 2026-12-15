import { describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { getUser } }) }));

import { sessionEnded } from "@/lib/session";

describe("sessionEnded", () => {
  it("is true for a missing session and for 400, 401 and 403 (a dead refresh token answers 400)", async () => {
    for (const status of [400, 401, 403]) {
      getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthApiError", status } });
      expect(await sessionEnded()).toBe(true);
    }
  });
  it("is false with a user, on a network error and on a server error", async () => {
    getUser.mockResolvedValueOnce({ data: { user: { id: "u" } }, error: null });
    expect(await sessionEnded()).toBe(false);
    getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthRetryableFetchError", status: 0 } });
    expect(await sessionEnded()).toBe(false);
    getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthApiError", status: 500 } });
    expect(await sessionEnded()).toBe(false);
    getUser.mockRejectedValueOnce(new Error("offline"));
    expect(await sessionEnded()).toBe(false);
  });
});
