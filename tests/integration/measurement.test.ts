/**
 * Measurement (docs/26, M1 and M2) through the real server actions, run against the local database with a signed-in
 * member's own client. Only who is calling and the cache refresh are replaced. Synthetic tenant (L-008: only this
 * file's own rows are asserted on).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MemberRole } from "@/modules/tenancy/model";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

type Caller = { client: SupabaseClient; userId: string; role: MemberRole };
const state: { caller: Caller | null; tenantId: string } = { caller: null, tenantId: "" };

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.caller!.client }));
vi.mock("@/modules/tenancy/context", async () => {
  const actual = await vi.importActual<typeof import("@/modules/tenancy/context")>("@/modules/tenancy/context");
  return {
    ...actual,
    requireRole: async (allowed: readonly MemberRole[]) => {
      const c = state.caller;
      if (!c) throw new actual.AuthorizationError("unauthenticated");
      if (!allowed.includes(c.role)) throw new actual.AuthorizationError("forbidden");
      return { userId: c.userId, memberships: [], active: { tenantId: state.tenantId, role: c.role } };
    },
  };
});

const { setCallFeedback, withdrawCallFeedback } = await import("@/modules/calls/feedback-actions");
const { feedbackForCalls } = await import("@/modules/calls/feedback-queries");
const { recordSignalAction } = await import("@/modules/measurement/actions");
const { purgeUsageSignals } = await import("@/modules/measurement/maintenance");
const { queryToday, listCalls } = await import("@/modules/calls/queries");

const db = serviceClient();
let tenant: SyntheticTenant;
let owner: Caller;
let staff: Caller;
const userIds: string[] = [];
const as = (c: Caller) => {
  state.caller = c;
  state.tenantId = tenant.tenantId;
};

async function makeCall(tag: string, over: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await db
    .from("calls")
    .insert({
      tenant_id: tenant.tenantId,
      agent_id: tenant.agentId,
      provider_conversation_id: `meas-${tag}-${Math.random().toString(36).slice(2, 8)}`,
      status: "completed",
      disposition: "info_only",
      follow_up_status: "none",
      ...over,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}
const followUp = async (id: string) => (await db.from("calls").select("follow_up_status").eq("id", id).single()).data!.follow_up_status as string;

beforeAll(async () => {
  tenant = await createTenant(db, "meas");
  const mk = async (role: MemberRole): Promise<Caller> => {
    const s = await createMemberSession(db, tenant.tenantId, role);
    userIds.push(s.userId);
    return { client: s.client, userId: s.userId, role };
  };
  owner = await mk("owner");
  staff = await mk("staff");
});

afterAll(async () => {
  await db.from("usage_signals").delete().eq("tenant_id", tenant.tenantId); // the tenant itself cannot be deleted (append-only audit_log)
  await deleteTenant(db, tenant.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("call feedback through the server actions", () => {
  it("flips a handled call to needs_action, and Today then lists it with the reason", async () => {
    const id = await makeCall("flip");
    as(owner);
    const before = await queryToday(owner.client, tenant.tenantId, { tab: "needs" });
    expect(before.items.map((i) => i.id)).not.toContain(id);

    expect(await setCallFeedback({ callId: id, reason: "wrong_price" })).toEqual({ ok: true });
    expect(await followUp(id)).toBe("needs_action");
    const today = await queryToday(owner.client, tenant.tenantId, { tab: "needs" });
    expect(today.items.map((i) => i.id)).toContain(id);
    const fb = await feedbackForCalls(tenant.tenantId, [id]);
    expect(fb.get(id)).toEqual({ mine: "wrong_price", latest: "wrong_price" });
  });

  it("changes the reason, and Remove (the Undo) withdraws it without undoing the follow-up", async () => {
    const id = await makeCall("change");
    as(owner);
    await setCallFeedback({ callId: id, reason: "other" });
    await setCallFeedback({ callId: id, reason: "booking_problem" });
    expect((await feedbackForCalls(tenant.tenantId, [id])).get(id)?.mine).toBe("booking_problem");
    const live = await db.from("call_feedback").select("id").eq("call_id", id).is("withdrawn_at", null);
    expect(live.data).toHaveLength(1);

    expect(await withdrawCallFeedback({ callId: id })).toEqual({ ok: true });
    expect((await feedbackForCalls(tenant.tenantId, [id])).get(id)).toBeUndefined();
    expect(await followUp(id)).toBe("needs_action");
    expect(await withdrawCallFeedback({ callId: id })).toEqual({ ok: false, code: "not_found" });
  });

  it("keeps each person's own feedback apart, but the need line shows the newest", async () => {
    const id = await makeCall("two");
    as(owner);
    await setCallFeedback({ callId: id, reason: "wrong_information" });
    as(staff);
    await setCallFeedback({ callId: id, reason: "hard_to_understand" });
    as(owner);
    const seenByOwner = (await feedbackForCalls(tenant.tenantId, [id])).get(id);
    expect(seenByOwner).toEqual({ mine: "wrong_information", latest: "hard_to_understand" });
  });

  it("refuses an unknown reason and a call that is not this business's, with the same answer as unknown", async () => {
    const id = await makeCall("refuse");
    const other = await createTenant(db, "meas-other");
    try {
      const { data } = await db.from("calls").insert({ tenant_id: other.tenantId, agent_id: other.agentId, provider_conversation_id: `meas-x-${id}`, status: "completed" }).select("id").single();
      as(owner);
      expect(await setCallFeedback({ callId: id, reason: "rude" })).toEqual({ ok: false, code: "invalid" });
      expect(await setCallFeedback({ callId: data!.id, reason: "other" })).toEqual({ ok: false, code: "not_found" });
      expect(await setCallFeedback({ callId: "00000000-0000-4000-8000-000000000000", reason: "other" })).toEqual({ ok: false, code: "not_found" });
      expect(await followUp(id)).toBe("none");
    } finally {
      await deleteTenant(db, other.tenantId);
    }
  });

  it("writes audit rows with ids and the reason enum only", async () => {
    const id = await makeCall("audit");
    as(owner);
    await setCallFeedback({ callId: id, reason: "promised_something" });
    const { data } = await db.from("audit_log").select("action, metadata").eq("tenant_id", tenant.tenantId).eq("resource_id", id).order("id");
    expect(data!.map((r) => r.action)).toEqual(["call.feedback_set", "call.follow_up_status_set"]);
    for (const row of data!) {
      for (const [k, v] of Object.entries(row.metadata as Record<string, unknown>)) {
        expect(["feedback_id", "reason", "from", "to", "via"]).toContain(k);
        expect(typeof v).toBe("string");
      }
    }
  });
});

describe("outcome filter query", () => {
  it("returns exactly one disposition, and the needs filter returns the triage rule", async () => {
    const booked = await makeCall("o-booked", { disposition: "booked" });
    const lead = await makeCall("o-lead", { disposition: "lead_captured" });
    const spam = await makeCall("o-spam", { disposition: "spam" });
    as(owner);
    const ids = async (outcome: Parameters<typeof listCalls>[1]["outcome"]) =>
      (await listCalls(tenant.tenantId, { outcome })).items.map((i) => i.id);
    // listCalls uses the cookie client; the mocked createClient hands it the member's own.
    const b = await ids("booked");
    expect(b).toContain(booked);
    expect(b).not.toContain(lead);
    expect(b).not.toContain(spam);
    expect(await ids("spam")).toEqual([spam]);
    expect(await ids("lead_captured")).toContain(lead);
    expect(await ids("needs")).toContain(lead);
    expect(await ids("needs")).not.toContain(booked);
    expect(await ids("booking_pending")).toEqual([]);
  });
});

describe("usage signals", () => {
  it("records an aggregate row for a member, and the member cannot read it back", async () => {
    as(staff);
    await recordSignalAction({ signal: "save_failed", area: "calls", action: "call.follow_up" });
    const mine = await db.from("usage_signals").select("signal, area, action").eq("tenant_id", tenant.tenantId).eq("user_id", staff.userId);
    expect(mine.data).toEqual([{ signal: "save_failed", area: "calls", action: "call.follow_up" }]);
    const read = await staff.client.from("usage_signals").select("id");
    expect(read.error).not.toBeNull();
  });

  it("drops anything outside the vocabulary without an error", async () => {
    as(staff);
    await expect(recordSignalAction({ signal: "clicked", area: "calls", action: "x" })).resolves.toBeUndefined();
    await expect(recordSignalAction({ signal: "undo_used", area: "billing", action: "x" })).resolves.toBeUndefined();
    await expect(recordSignalAction({ signal: "undo_used", area: "calls", action: "has spaces and words" })).resolves.toBeUndefined();
    await expect(recordSignalAction({ signal: "undo_used", area: "calls", action: "jane_doe.called_twice" })).resolves.toBeUndefined();
    state.caller = null;
    await expect(recordSignalAction({ signal: "undo_used", area: "calls", action: "call.undo" })).resolves.toBeUndefined();
    const rows = await db.from("usage_signals").select("id").eq("tenant_id", tenant.tenantId).eq("user_id", staff.userId);
    expect(rows.data).toHaveLength(1);
  });

  it("the maintenance purge removes only rows older than 180 days", async () => {
    const old = await db.from("usage_signals").insert({ tenant_id: tenant.tenantId, user_id: owner.userId, signal: "undo_used", area: "today", action: "call.undo", created_at: new Date(Date.now() - 181 * 86_400_000).toISOString() }).select("id").single();
    const fresh = await db.from("usage_signals").insert({ tenant_id: tenant.tenantId, user_id: owner.userId, signal: "undo_used", area: "today", action: "customer.undo" }).select("id").single();
    const { purged } = await purgeUsageSignals(db);
    expect(purged).toBeGreaterThanOrEqual(1);
    expect((await db.from("usage_signals").select("id").eq("id", old.data!.id)).data).toHaveLength(0);
    expect((await db.from("usage_signals").select("id").eq("id", fresh.data!.id)).data).toHaveLength(1);
  });

  it("members cannot run the purge", async () => {
    const r = await owner.client.rpc("purge_usage_signals", { p_older_than_days: 1 });
    expect(r.error).not.toBeNull();
  });
});

describe("parallel rounds (L-017)", () => {
  const ROUNDS = 20;

  it("call_feedback_set racing set_follow_up_status('done') always ends consistent", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const id = await makeCall(`race-${round}`);
      const [fb, done] = await Promise.all([
        owner.client.rpc("call_feedback_set", { p_tenant_id: tenant.tenantId, p_call_id: id, p_reason: "other" }),
        staff.client.rpc("set_follow_up_status", { p_tenant_id: tenant.tenantId, p_call_id: id, p_status: "done" }),
      ]);
      expect(fb.error).toBeNull();
      expect(done.error).toBeNull();
      const end = await followUp(id);
      const audits = await db.from("audit_log").select("action, metadata").eq("tenant_id", tenant.tenantId).eq("resource_id", id).order("id");
      const actions = audits.data!.map((r) => r.action as string);
      const flips = audits.data!.filter((r) => r.action === "call.follow_up_status_set").map((r) => r.metadata as { from: string; to: string });
      // Serialised either way: feedback first (none -> needs_action -> done) or done first (stays done, no flip).
      expect(end).toBe("done");
      expect(actions.filter((a) => a === "call.feedback_set")).toHaveLength(1);
      const chain = flips.map((f) => `${f.from}>${f.to}`);
      expect(["none>done", "none>needs_action,needs_action>done"]).toContain(chain.join(","));
      expect((await db.from("call_feedback").select("id").eq("call_id", id).is("withdrawn_at", null)).data).toHaveLength(1);
    }
  });

  it("record_signal at the cap never writes more than 200 rows under parallel calls", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const s = await createMemberSession(db, tenant.tenantId, "staff");
      userIds.push(s.userId);
      const filler = Array.from({ length: 190 }, () => ({ tenant_id: tenant.tenantId, user_id: s.userId, signal: "save_failed", area: "calls", action: "call.undo" }));
      const ins = await db.from("usage_signals").insert(filler);
      expect(ins.error).toBeNull();
      const results = await Promise.all(
        Array.from({ length: 30 }, () => s.client.rpc("record_signal", { p_tenant_id: tenant.tenantId, p_signal: "undo_used", p_area: "calls", p_action: "call.undo" })),
      );
      expect(results.every((r) => r.error === null)).toBe(true);
      expect(results.filter((r) => r.data === true)).toHaveLength(10);
      const n = await db.from("usage_signals").select("id", { count: "exact", head: true }).eq("user_id", s.userId);
      expect(n.count).toBe(200);
    }
  }, 120_000);
});
