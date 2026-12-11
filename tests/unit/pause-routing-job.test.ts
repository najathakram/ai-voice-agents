import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { notConnectedRouting } from "@/integrations/voice-routing/not-connected";
import { runRoutingTick } from "@/modules/pause/routing-job";
import { createFakeRouting } from "../support/fake-routing";

// The routing tick against an in-memory database double and the fake provider. Synthetic numbers only.
const A = "a1111111-1111-4111-8111-111111111111";
const B = "b2222222-2222-4222-8222-222222222222";
const VM = "+15550100111";
const VM2 = "+15550100122";

interface Desired {
  tenant_id: string;
  /** Defaults to active. */
  status?: string;
  paused: boolean;
  voicemail_number: string | null;
}
interface Recorded {
  p_tenant_id: string;
  p_adapter_status: string;
  p_observed_paused: boolean | null;
  p_observed_forward_to: string | null;
  p_in_sync: boolean | null;
  p_applied: boolean;
  p_error_code: string | null;
  p_audit_action: string | null;
  p_desired_paused: boolean;
}

/** Answers routing_desired_service from `desired`, keeps a routing table like the real function does, and logs every record call. */
function fakeDb(desired: Desired[], failRecordFor: string[] = [], held: string[] = []) {
  const recorded: Recorded[] = [];
  const claims: string[] = [];
  const desiredCalls: Array<string | null> = [];
  const table = new Map<string, { tenant_id: string; adapter_status: string; observed_paused: boolean | null; observed_forward_to: string | null }>();
  const db = {
    desired,
    recorded,
    claims,
    desiredCalls,
    rpc: async (name: string, args?: Recorded & { p_tenant_id?: string }) => {
      if (name === "routing_desired_service") {
        const only = (args as { p_tenant_id?: string } | undefined)?.p_tenant_id ?? null;
        desiredCalls.push(only);
        const rows = db.desired.filter((d) => !only || d.tenant_id === only).map((d) => ({ status: "active", ...d }));
        return { data: rows, error: null };
      }
      if (name === "routing_claim_service") {
        const id = (args as { p_tenant_id: string }).p_tenant_id;
        claims.push(id);
        return { data: !held.includes(id), error: null };
      }
      if (name === "routing_observed_record_service" && args) {
        if (failRecordFor.includes(args.p_tenant_id)) throw new Error("database down");
        recorded.push(args);
        const old = table.get(args.p_tenant_id);
        table.set(args.p_tenant_id, {
          tenant_id: args.p_tenant_id,
          adapter_status: args.p_adapter_status,
          observed_paused: args.p_adapter_status === "observed" ? args.p_observed_paused : (old?.observed_paused ?? null),
          observed_forward_to: args.p_adapter_status === "observed" ? args.p_observed_forward_to : (old?.observed_forward_to ?? null),
        });
        return { data: { ok: true }, error: null };
      }
      return { data: null, error: { message: "unexpected" } };
    },
    from: () => ({
      select: () => ({
        eq: (_column: string, id: string) => ({ maybeSingle: async () => ({ data: table.get(id) ?? null, error: null }) }),
      }),
    }),
  };
  return db;
}
const asClient = (db: object) => db as unknown as SupabaseClient;
const last = (db: { recorded: Recorded[] }) => db.recorded[db.recorded.length - 1]!;

describe("routing tick", () => {
  it("with no provider lever it records not connected and changes nothing", async () => {
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    const r = await runRoutingTick(asClient(db), notConnectedRouting);
    expect(r).toMatchObject({ checked: 1, notConnected: 1, applied: 0, failed: 0 });
    expect(last(db)).toMatchObject({ p_adapter_status: "not_connected", p_in_sync: null, p_applied: false, p_audit_action: null });
  });

  it("applies a pause once, then leaves it alone while the provider matches", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    const first = await runRoutingTick(asClient(db), routing);
    expect(first).toMatchObject({ applied: 1, reapplied: 0, unchanged: 0 });
    expect(routing.applies).toEqual([{ tenantId: A, desired: { paused: true, forwardTo: VM } }]);
    expect(routing.reads).toHaveLength(2); // before and after the write
    expect(last(db)).toMatchObject({ p_adapter_status: "observed", p_observed_paused: true, p_observed_forward_to: VM, p_in_sync: true, p_applied: true, p_audit_action: "routing.applied" });

    const second = await runRoutingTick(asClient(db), routing);
    expect(second).toMatchObject({ unchanged: 1, applied: 0 });
    expect(routing.applies).toHaveLength(1);
    expect(last(db)).toMatchObject({ p_in_sync: true, p_applied: false, p_audit_action: null });
  });

  it("a provider reset during a pause is corrected on the next tick and audited as reapplied", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    await runRoutingTick(asClient(db), routing);
    routing.setExternally(A, { paused: false, forwardTo: null }); // an agent publish sets inbound_rollout back to 1.0
    const r = await runRoutingTick(asClient(db), routing);
    expect(r).toMatchObject({ reapplied: 1, applied: 0 });
    expect(routing.state.get(A)).toEqual({ paused: true, forwardTo: VM });
    expect(last(db)).toMatchObject({ p_audit_action: "routing.reapplied", p_in_sync: true });
  });

  it("the other direction too: a provider left paused after the resume is set back", async () => {
    const routing = createFakeRouting();
    routing.setExternally(A, { paused: true, forwardTo: VM });
    const db = fakeDb([{ tenant_id: A, paused: false, voicemail_number: VM }]);
    const r = await runRoutingTick(asClient(db), routing);
    expect(r.applied).toBe(1);
    expect(routing.state.get(A)).toEqual({ paused: false, forwardTo: null });
  });

  it("a voicemail change while paused re-applies the new number", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    await runRoutingTick(asClient(db), routing);
    db.desired = [{ tenant_id: A, paused: true, voicemail_number: VM2 }];
    await runRoutingTick(asClient(db), routing);
    expect(routing.state.get(A)).toEqual({ paused: true, forwardTo: VM2 });
    expect(last(db)).toMatchObject({ p_observed_forward_to: VM2, p_in_sync: true });
  });

  it("an unreadable provider is recorded as unknown and nothing is written to it", async () => {
    const routing = createFakeRouting();
    routing.failReads("unknown", "throw");
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }, { tenant_id: B, paused: true, voicemail_number: VM }]);
    const r = await runRoutingTick(asClient(db), routing);
    expect(r.failed).toBe(2);
    expect(routing.applies).toHaveLength(0);
    expect(db.recorded.map((x) => [x.p_adapter_status, x.p_in_sync, x.p_error_code])).toEqual([
      ["unknown", false, "provider_unavailable"],
      ["unknown", false, "read_failed"],
    ]);
  });

  it("a rejected write is recorded as it is: still different, an attempt counted, no audit row", async () => {
    const routing = createFakeRouting();
    routing.failApplies("rejected");
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    const r = await runRoutingTick(asClient(db), routing);
    expect(r.failed).toBe(1);
    expect(last(db)).toMatchObject({ p_observed_paused: false, p_in_sync: false, p_applied: true, p_error_code: "provider_rejected", p_audit_action: null });
  });

  it("a write whose answer was lost is judged by the read that follows (L-027)", async () => {
    const routing = createFakeRouting();
    routing.failApplies("unknown_after_apply");
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    const r = await runRoutingTick(asClient(db), routing);
    expect(r.applied).toBe(1);
    expect(last(db)).toMatchObject({ p_in_sync: true, p_error_code: null, p_audit_action: "routing.applied" });

    const routing2 = createFakeRouting();
    routing2.failApplies("unknown_before_apply");
    const db2 = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    const r2 = await runRoutingTick(asClient(db2), routing2);
    expect(r2.failed).toBe(1);
    expect(last(db2)).toMatchObject({ p_in_sync: false, p_error_code: "timeout", p_audit_action: null });

    // The next tick tries again and now succeeds.
    const r3 = await runRoutingTick(asClient(db2), routing2);
    expect(r3.applied).toBe(1);
  });

  it("a thrown write is the same as an unknown one", async () => {
    const routing = createFakeRouting();
    routing.failApplies("throw");
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    const r = await runRoutingTick(asClient(db), routing);
    expect(r.failed).toBe(1);
    expect(last(db)).toMatchObject({ p_error_code: "apply_failed", p_in_sync: false });
  });

  it("a pause with no voicemail number is never applied", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: null }]);
    const r = await runRoutingTick(asClient(db), routing);
    expect(routing.applies).toHaveLength(0);
    expect(r.unchanged).toBe(1);
    expect(last(db)).toMatchObject({ p_error_code: "needs_voicemail_number", p_desired_paused: false });
  });

  it("only the named business when asked (Try again), and one failing business does not stop the next", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }, { tenant_id: B, paused: true, voicemail_number: VM }]);
    const only = await runRoutingTick(asClient(db), routing, { tenantId: B });
    expect(only.checked).toBe(1);
    expect(routing.applies.map((x) => x.tenantId)).toEqual([B]);

    const routing2 = createFakeRouting();
    const db2 = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }, { tenant_id: B, paused: true, voicemail_number: VM }], [A]);
    const both = await runRoutingTick(asClient(db2), routing2);
    expect(both.checked).toBe(2);
    expect(both.failed).toBe(1);
    expect(routing2.state.get(B)).toEqual({ paused: true, forwardTo: VM });
  });

  it("a business whose turn another tick holds is left alone (no read, no apply, no record)", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }, { tenant_id: B, paused: true, voicemail_number: VM }], [], [A]);
    const r = await runRoutingTick(asClient(db), routing);
    expect(r).toMatchObject({ busy: 1, checked: 1, applied: 1 });
    expect(routing.reads.filter((id) => id === A)).toHaveLength(0);
    expect(routing.state.get(A)).toBeUndefined();
    expect(db.recorded.map((x) => x.p_tenant_id)).toEqual([B]);
  });

  it("Try again names one business: it claims, lists and reads that business only", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }, { tenant_id: B, paused: true, voicemail_number: VM }]);
    await runRoutingTick(asClient(db), routing, { tenantId: A });
    expect(db.claims).toEqual([A]);
    expect(db.desiredCalls.every((c) => c === A)).toBe(true);
    expect(routing.reads.every((id) => id === A)).toBe(true);
  });

  it("a state that changed while the provider was being read is not applied (the owner resumed)", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }]);
    const slow = {
      ...routing,
      read: async (id: string) => {
        const seen = await routing.read(id);
        db.desired = [{ tenant_id: A, paused: false, voicemail_number: VM }]; // resumed meanwhile
        return seen;
      },
    };
    const r = await runRoutingTick(asClient(db), slow);
    expect(routing.applies).toHaveLength(0);
    expect(r).toMatchObject({ unchanged: 1, applied: 0 });
    expect(last(db)).toMatchObject({ p_in_sync: true, p_desired_paused: false });
  });

  it("a suspended business is read and recorded, never changed", async () => {
    const routing = createFakeRouting();
    routing.setExternally(A, { paused: true, forwardTo: VM });
    const db = fakeDb([{ tenant_id: A, status: "suspended", paused: false, voicemail_number: VM }]);
    const r = await runRoutingTick(asClient(db), routing);
    expect(r).toMatchObject({ suspended: 1, applied: 0, failed: 0 });
    expect(routing.applies).toHaveLength(0);
    expect(routing.state.get(A)).toEqual({ paused: true, forwardTo: VM });
    expect(last(db)).toMatchObject({ p_adapter_status: "observed", p_observed_paused: true, p_in_sync: null, p_applied: false, p_error_code: "suspended", p_audit_action: null });
  });

  it("stops starting new businesses when its time budget is spent", async () => {
    const routing = createFakeRouting();
    const db = fakeDb([{ tenant_id: A, paused: true, voicemail_number: VM }, { tenant_id: B, paused: true, voicemail_number: VM }]);
    const r = await runRoutingTick(asClient(db), routing, { budgetMs: -1 });
    expect(r.stoppedEarly).toBe(true);
    expect(r.checked).toBe(0);
  });
});
