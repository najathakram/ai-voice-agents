import { describe, expect, it, vi } from "vitest";
import { alertKindLabel } from "@/modules/platform/billing-health";

const state: { rows: unknown[] | null; error: unknown } = { rows: [], error: null };
const health = { ok: true, undelivered: 2, refunds_waiting: 0, billing_job: null, reconcile_job: null };
vi.mock("@/server/env", () => ({ serverEnv: () => ({}) }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({}) })); // no stored values
vi.mock("@/integrations/stripe/client", () => ({ getStripeBilling: () => ({ ok: false }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({ data: health, error: null }),
    from: () => {
      const q: Record<string, unknown> = {};
      const chain = new Proxy(q, {
        get: (_t, k) => (k === "then" ? (ok: (v: unknown) => unknown) => ok({ data: state.rows, error: state.error }) : () => chain),
      });
      return chain;
    },
  }),
}));
const { loadBillingLines } = await import("@/modules/platform/queries");

describe("alertKindLabel", () => {
  it("reads plainly", () => {
    expect(alertKindLabel("platform_payment_failed")).toBe("Payment failed");
    expect(alertKindLabel("usage_cap")).toBe("Usage cap");
    expect(alertKindLabel("service_after_lapse")).toBe("Lapsed or suspended, still taking calls");
    expect(alertKindLabel("platform_")).toBe("Billing alert");
  });
});

describe("loadBillingLines waiting alerts", () => {
  it("lists kind and business only, never the dedupe key", async () => {
    state.rows = [{ kind: "platform_payment_failed", tenant_id: "t1", dedupe_key: "secret-key" }, { kind: "x", tenant_id: null }];
    state.error = null;
    const r = await loadBillingLines();
    expect(r?.waiting).toEqual([{ kind: "platform_payment_failed", tenantId: "t1" }, { kind: "x", tenantId: null }]);
    expect(JSON.stringify(r)).not.toContain("secret-key");
  });
  it("a delete that has not gone through is not called an unsaved refusal", async () => {
    state.rows = [
      { kind: "recording_refusal_not_saved", tenant_id: "t1", dedupe_key: "recording_refusal_not_saved:t1:conv-1:delete" },
      { kind: "recording_refusal_not_saved", tenant_id: "t1", dedupe_key: "recording_refusal_not_saved:t1:conv-2" },
    ];
    state.error = null;
    const labels = (await loadBillingLines())?.waiting.map((a) => alertKindLabel(a.kind));
    expect(labels).toEqual(["A recording delete has not gone through", "Recording refusal may not be saved"]);
  });
  it("returns null when the alerts cannot be read, so a count is never shown with an empty list", async () => {
    state.rows = null;
    state.error = { message: "boom" };
    await expect(loadBillingLines()).resolves.toBeNull();
  });
});
