import { describe, expect, it, vi } from "vitest";
import { parsePausedSenders, pausedReasonLabel } from "@/modules/platform/paused-senders";

const state: { data: unknown; error: unknown } = { data: null, error: null };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async () => ({ data: state.data, error: state.error }) }) }));
const { loadPausedSenders } = await import("@/modules/platform/queries");

const row = (o: object) => ({ tenant_id: "t1", tenant_name: "Acme", scope: "tenant", state_reason: "carrier_errors", updated_at: "2026-12-13T10:00:00Z", ...o });

describe("pausedReasonLabel", () => {
  it("reads in plain words, never the raw code", () => {
    expect(pausedReasonLabel("carrier_errors")).toBe("Too many carrier errors");
    expect(pausedReasonLabel("weird_code")).toBe("Paused by the system");
    expect(pausedReasonLabel(null)).toBe("Paused by the system");
  });
});

describe("parsePausedSenders", () => {
  it("maps a tenant sender and a platform sender", () => {
    const r = parsePausedSenders({ ok: true, senders: [row({}), row({ tenant_id: null, tenant_name: null, scope: "platform", state_reason: "x" })] });
    expect(r).toEqual([
      { tenantId: "t1", name: "Acme", reason: "Too many carrier errors", since: "2026-12-13T10:00:00Z" },
      { tenantId: null, name: null, reason: "Paused by the system", since: "2026-12-13T10:00:00Z" },
    ]);
  });
  it("is empty for none", () => expect(parsePausedSenders({ ok: true, senders: [] })).toEqual([]));
  it("is null for a refusal or a bad shape", () => {
    expect(parsePausedSenders({ error: "not_found" })).toBeNull();
    expect(parsePausedSenders(null)).toBeNull();
  });
});

describe("loadPausedSenders", () => {
  it("returns null when the call fails, never an empty list", async () => {
    state.data = null;
    state.error = { message: "boom" };
    await expect(loadPausedSenders()).resolves.toBeNull();
  });
  it("returns the mapped list", async () => {
    state.data = { ok: true, senders: [row({})] };
    state.error = null;
    await expect(loadPausedSenders()).resolves.toHaveLength(1);
  });
});
