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
  const who = async (allowed: readonly MemberRole[]) => {
    const c = state.caller;
    if (!c) throw new actual.AuthorizationError("unauthenticated");
    if (!allowed.includes(c.role)) throw new actual.AuthorizationError("forbidden");
    return { userId: c.userId, memberships: [], active: { tenantId: state.tenantId, role: c.role } };
  };
  return {
    ...actual,
    requireRole: (allowed: readonly MemberRole[]) => who(allowed),
    requireRoleNoPageCheck: (allowed: readonly MemberRole[]) => who(allowed),
  };
});

const { setCallFeedback, withdrawCallFeedback } = await import("@/modules/calls/feedback-actions");
const { feedbackForCalls } = await import("@/modules/calls/feedback-queries");
const { recordSignalAction } = await import("@/modules/measurement/actions");
const { purgeUsageSignals } = await import("@/modules/measurement/maintenance");
const { queryToday, listCalls, queryLast7, queryCallsForExport } = await import("@/modules/calls/queries");
const { CALL_DISPOSITIONS, FOLLOW_UP_STATUSES } = await import("@/modules/calls/types");
const { HANDLED_FILTER, needsOwnerFilter, isHandled, needsOwner } = await import("@/modules/calls/triage");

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

    expect(await setCallFeedback({ tenantId: tenant.tenantId, callId: id, reason: "wrong_price" })).toEqual({ ok: true });
    expect(await followUp(id)).toBe("needs_action");
    const today = await queryToday(owner.client, tenant.tenantId, { tab: "needs" });
    expect(today.items.map((i) => i.id)).toContain(id);
    const fb = await feedbackForCalls(tenant.tenantId, [id]);
    expect(fb.get(id)).toEqual({ mine: "wrong_price", latest: "wrong_price" });
  });

  it("changes the reason, and Remove (the Undo) withdraws it without undoing the follow-up", async () => {
    const id = await makeCall("change");
    as(owner);
    await setCallFeedback({ tenantId: tenant.tenantId, callId: id, reason: "other" });
    await setCallFeedback({ tenantId: tenant.tenantId, callId: id, reason: "booking_problem" });
    expect((await feedbackForCalls(tenant.tenantId, [id])).get(id)?.mine).toBe("booking_problem");
    const live = await db.from("call_feedback").select("id").eq("call_id", id).is("withdrawn_at", null);
    expect(live.data).toHaveLength(1);

    expect(await withdrawCallFeedback({ tenantId: tenant.tenantId, callId: id })).toEqual({ ok: true });
    expect((await feedbackForCalls(tenant.tenantId, [id])).get(id)).toBeUndefined();
    expect(await followUp(id)).toBe("needs_action");
    expect(await withdrawCallFeedback({ tenantId: tenant.tenantId, callId: id })).toEqual({ ok: false, code: "not_found" });
  });

  it("keeps each person's own feedback apart, but the need line shows the newest", async () => {
    const id = await makeCall("two");
    as(owner);
    await setCallFeedback({ tenantId: tenant.tenantId, callId: id, reason: "wrong_information" });
    as(staff);
    await setCallFeedback({ tenantId: tenant.tenantId, callId: id, reason: "hard_to_understand" });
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
      expect(await setCallFeedback({ tenantId: tenant.tenantId, callId: id, reason: "rude" })).toEqual({ ok: false, code: "invalid" });
      expect(await setCallFeedback({ tenantId: tenant.tenantId, callId: data!.id, reason: "other" })).toEqual({ ok: false, code: "not_found" });
      expect(await setCallFeedback({ tenantId: tenant.tenantId, callId: "00000000-0000-4000-8000-000000000000", reason: "other" })).toEqual({ ok: false, code: "not_found" });
      expect(await followUp(id)).toBe("none");
    } finally {
      await deleteTenant(db, other.tenantId);
    }
  });

  it("writes audit rows with ids and the reason enum only", async () => {
    const id = await makeCall("audit");
    as(owner);
    await setCallFeedback({ tenantId: tenant.tenantId, callId: id, reason: "promised_something" });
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

// ================================================================ S6 B5: the Last 7 days strip (decision section 5)

describe("the last 7 days strip", () => {
  const DAY = 86_400_000;
  const now = Date.now();
  const inWindow = new Date(now - 1 * DAY).toISOString();
  const outsideWindow = new Date(now - 8 * DAY).toISOString();
  const STATUSES = ["in_progress", "completed", "failed"] as const;
  let own: SyntheticTenant; // the business whose strip is read
  let other: SyntheticTenant; // a second business with its own rows in the same window
  let ownOwner: Caller;
  const inWindowCombos = new Map<string, { sortAt: string; status: (typeof STATUSES)[number]; disposition: (typeof CALL_DISPOSITIONS)[number]; followUpStatus: (typeof FOLLOW_UP_STATUSES)[number]; urgency: "normal" }>();
  let apptN = 0;

  async function seedCalls(t: SyntheticTenant, startedAt: string, tag: string) {
    const rows = [];
    for (const status of STATUSES)
      for (const disposition of CALL_DISPOSITIONS)
        for (const followUpStatus of FOLLOW_UP_STATUSES)
          rows.push({
            tenant_id: t.tenantId,
            agent_id: t.agentId,
            provider_conversation_id: `strip-${tag}-${status}-${disposition}-${followUpStatus}-${Math.random().toString(36).slice(2, 8)}`,
            status,
            disposition,
            follow_up_status: followUpStatus,
            started_at: startedAt,
          });
    const { data, error } = await db.from("calls").insert(rows).select("id, status, disposition, follow_up_status");
    if (error) throw error;
    return data ?? [];
  }

  async function seedJobsAndVisits(t: SyntheticTenant, callIn: string, callOut: string, staff: string, type: string) {
    const contact = await db.from("contacts").insert({ tenant_id: t.tenantId, name: "Strip Caller (synthetic)", phone_e164: "+15550190001" }).select("id").single();
    if (contact.error) throw contact.error;
    const contactId = contact.data.id as string;
    const lead = (over: Record<string, unknown>) => ({ tenant_id: t.tenantId, contact_id: contactId, stage: "new", created_at: inWindow, ...over }); // every row names created_at (L-054)
    const jobs = await db.from("leads").insert([
      lead({ source_call_id: callIn }), // counted
      lead({ source_call_id: callIn }), // counted
      lead({ source_call_id: null }), // made by hand: not from a call
      lead({ source_call_id: callOut, created_at: outsideWindow }), // before the window
    ]);
    if (jobs.error) throw jobs.error;
    const visit = (status: string, over: Record<string, unknown> = {}) => {
      apptN += 1;
      const start = new Date(now + (30 + apptN) * DAY);
      const end = new Date(start.getTime() + 3600_000);
      return {
        tenant_id: t.tenantId,
        staff_id: staff,
        appointment_type_id: type,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        block_start: start.toISOString(),
        block_end: end.toISOString(),
        status,
        created_by_kind: "receptionist",
        source_call_id: callIn,
        created_at: inWindow,
        ...over,
      };
    };
    const past = (n: number) => {
      const start = new Date(now - (20 + n) * DAY);
      const end = new Date(start.getTime() + 3600_000);
      return { starts_at: start.toISOString(), ends_at: end.toISOString(), block_start: start.toISOString(), block_end: end.toISOString() };
    };
    // The proof of a booking is the audit row the confirm step writes (see public.visits_booked), not the status it has now.
    const confirmedOnce = await db.from("appointments").insert([
      visit("confirmed"), // counted
      visit("completed", { ...past(1), finished_at: new Date(now - 19 * DAY).toISOString() }), // counted
      visit("no_show", { ...past(2), finished_at: new Date(now - 18 * DAY).toISOString() }), // counted: booked, whatever became of it
      visit("cancelled"), // counted: it was booked, then cancelled
      visit("confirmed", { source_call_id: null }), // counted: the call row was not linked to it yet
      visit("confirmed", { created_by_kind: "user", source_call_id: null }), // made by hand
      visit("confirmed", { created_at: outsideWindow }), // before the window
    ]).select("id");
    if (confirmedOnce.error) throw confirmedOnce.error;
    const proof = await db.from("audit_log").insert(
      confirmedOnce.data.map((v) => ({ tenant_id: t.tenantId, actor_kind: "service", action: "appointment.confirmed", resource_type: "appointment", resource_id: v.id as string })),
    );
    if (proof.error) throw proof.error;
    const neverConfirmed = await db.from("appointments").insert([visit("cancelled")]); // no audit row: not counted
    if (neverConfirmed.error) throw neverConfirmed.error;
  }

  beforeAll(async () => {
    own = await createTenant(db, "strip-own");
    other = await createTenant(db, "strip-other");
    const s = await createMemberSession(db, own.tenantId, "owner");
    userIds.push(s.userId);
    ownOwner = { client: s.client, userId: s.userId, role: "owner" };
    for (const r of await seedCalls(own, inWindow, "in")) inWindowCombos.set(r.id, { sortAt: inWindow, status: r.status, disposition: r.disposition, followUpStatus: r.follow_up_status, urgency: "normal" }); // these rows are all normal calls
    await seedCalls(own, outsideWindow, "out");
    await seedCalls(other, inWindow, "in");
    for (const t of [own, other]) {
      const pick = async (startedAt: string) => {
        const { data, error } = await db.from("calls").select("id").eq("tenant_id", t.tenantId).eq("started_at", startedAt).eq("status", "completed").eq("disposition", "booked").limit(1).single();
        if (error) throw error;
        return data.id as string;
      };
      const callIn = await pick(inWindow);
      const callOut = await pick(outsideWindow).catch(async () => callIn);
      const st = await db.from("staff").insert({ tenant_id: t.tenantId, name: "Strip Staff (synthetic)" }).select("id").single();
      if (st.error) throw st.error;
      const ty = await db.from("appointment_types").insert({ tenant_id: t.tenantId, name: "Strip visit", duration_minutes: 60 }).select("id").single();
      if (ty.error) throw ty.error;
      await seedJobsAndVisits(t, callIn, callOut, st.data.id as string, ty.data.id as string);
    }
  });

  afterAll(async () => {
    await deleteTenant(db, own.tenantId);
    await deleteTenant(db, other.tenantId);
  });

  it("[X] last 7 days counts only own tenant", async () => {
    const mine = await queryLast7(ownOwner.client, own.tenantId, now);
    // The other business has the same rows in the same window; none of them are counted here.
    const expectedNeeds = [...inWindowCombos.values()].filter((c) => needsOwner(c, now)).length;
    expect(mine).toMatchObject({ needsYou: expectedNeeds, jobs: 2, visits: 5 });
    // Reading the other business's id through this person's session counts nothing (RLS), not even a leak of zero rows with a number.
    expect(await queryLast7(ownOwner.client, other.tenantId, now)).toMatchObject({ answered: 0, needsYou: 0, done: 0, jobs: 0, visits: 0 });
    // The export of the other business through this session is empty too.
    const exported = await queryCallsForExport(ownOwner.client, other.tenantId, { outcome: "all", since: "7d", now });
    expect(exported.items).toHaveLength(0);
  });

  it("counts follow the one triage rule over all 81 combinations, inside the window only", async () => {
    const mine = await queryLast7(ownOwner.client, own.tenantId, now);
    const combos = [...inWindowCombos.values()];
    expect(combos).toHaveLength(81);
    expect(mine.needsYou).toBe(combos.filter((c) => needsOwner(c, now)).length);
    expect(mine.done).toBe(combos.filter((c) => isHandled(c)).length);
    expect(mine.answered).toBe(combos.filter((c) => c.status === "completed" && c.disposition !== "spam").length);
    // The strings the strip counted with are the list's own constants, not a copy.
    expect(needsOwnerFilter()).toContain("follow_up_status.eq.needs_action");
    expect(HANDLED_FILTER).toContain("follow_up_status.eq.done");
  });

  it("every strip count equals the row count of the list it links to", async () => {
    const strip = await queryLast7(ownOwner.client, own.tenantId, now);
    const rows = async (outcome: "all" | "needs" | "done") => (await queryCallsForExport(ownOwner.client, own.tenantId, { outcome, since: "7d", now })).items;
    const answeredList = await rows("all");
    const needsList = await rows("needs");
    const doneList = await rows("done");
    expect(answeredList).toHaveLength(strip.answered);
    expect(needsList).toHaveLength(strip.needsYou);
    expect(doneList).toHaveLength(strip.done);
    // And they are the right rows: the same ids the rule picks, none from outside the window.
    const byRule = (pick: (c: { sortAt: string; status: string; disposition: string; followUpStatus: string }) => boolean) =>
      [...inWindowCombos].filter(([, c]) => pick(c as never)).map(([id]) => id).sort();
    expect(answeredList.map((i) => i.id).sort()).toEqual(byRule((c) => c.status === "completed" && c.disposition !== "spam"));
    expect(needsList.map((i) => i.id).sort()).toEqual(byRule((c) => needsOwner(c as never, now)));
    expect(doneList.map((i) => i.id).sort()).toEqual(byRule((c) => isHandled(c as never)));
    // The paged list (25 a page) walks to the same total.
    state.caller = ownOwner;
    state.tenantId = own.tenantId;
    let page = await listCalls(own.tenantId, { outcome: "needs", since: "7d", now });
    let walked = page.items.length;
    while (page.nextCursor) {
      page = await listCalls(own.tenantId, { outcome: "needs", since: "7d", now, cursor: page.nextCursor });
      walked += page.items.length;
    }
    expect(walked).toBe(strip.needsYou);
  });

  it("jobs count only those made from a call in the window; visits only those the receptionist booked (ever confirmed) in the window", async () => {
    const strip = await queryLast7(ownOwner.client, own.tenantId, now);
    expect(strip.jobs).toBe(2);
    expect(strip.visits).toBe(5);
  });

  it("the export reads page after page, newest first, and says when it was cut at the cap", async () => {
    const all = await queryCallsForExport(ownOwner.client, own.tenantId, { outcome: "all" });
    expect(all.items).toHaveLength(162);
    expect(all.truncated).toBe(false);
    const cut = await queryCallsForExport(ownOwner.client, own.tenantId, { outcome: "all" }, 100);
    expect(cut.items).toHaveLength(100);
    expect(cut.truncated).toBe(true);
    const exact = await queryCallsForExport(ownOwner.client, own.tenantId, { outcome: "all" }, 162);
    expect(exact.items).toHaveLength(162);
    expect(exact.truncated).toBe(false);
    // Several small pages give the same rows in the same order, none twice.
    const paged = await queryCallsForExport(ownOwner.client, own.tenantId, { outcome: "all" }, 162, 50);
    expect(paged.items.map((i) => i.id)).toEqual(all.items.map((i) => i.id));
    expect(new Set(all.items.map((i) => i.id)).size).toBe(162);
    const times = all.items.map((i) => Date.parse(i.sortAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});
