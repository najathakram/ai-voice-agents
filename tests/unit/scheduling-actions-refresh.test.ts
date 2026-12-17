import { describe, expect, it, vi } from "vitest";

/** P59: a visit action answers with its own result only. The screen refreshes itself (router.refresh) after every action. */

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/modules/tenancy/context", () => ({
  AuthorizationError: class extends Error {},
  requireRole: async () => ({ active: { tenantId: "11111111-1111-1111-1111-111111111111" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async () => ({ data: { error: "slot_taken" }, error: null }) }) }));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => ({}) }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({}) }));
vi.mock("@/integrations/google/tokens", () => ({ googleConfigFrom: () => null }));
vi.mock("@/modules/scheduling/resolver", () => ({ googleResolver: () => ({}) }));

const { holdSlot } = await import("@/modules/scheduling/actions");

describe("holdSlot", () => {
  it("answers and does not render the visits page inside its own answer", async () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const r = await holdSlot({ tenantId: id, staffId: id, appointmentTypeId: id, startsAt: "2026-12-20T15:00:00.000Z" });
    expect(r).toMatchObject({ ok: false });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
