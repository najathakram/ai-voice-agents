/** Today queue: the PostgREST filter strings must select exactly what triage.ts says. Synthetic rows only. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { HANDLED_FILTER, isHandled, needsOwner, needsOwnerFilter } from "@/modules/calls/triage";
import {
  CALL_DISPOSITIONS,
  FOLLOW_UP_STATUSES,
  type CallStatus,
} from "@/modules/calls/types";
import { queryToday } from "@/modules/calls/queries";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const STATUSES: CallStatus[] = ["in_progress", "completed", "failed"];
let tenant: SyntheticTenant;
const all = new Map<string, { sortAt: string; status: CallStatus; disposition: (typeof CALL_DISPOSITIONS)[number]; followUpStatus: (typeof FOLLOW_UP_STATUSES)[number]; urgency: "normal" | "urgent" }>();

beforeAll(async () => {
  tenant = await createTenant(db, "today");
  const run = randomUUID().slice(0, 8);
  const rows = [];
  for (const urgency of ["normal", "urgent"] as const)
    for (const status of STATUSES)
      for (const disposition of CALL_DISPOSITIONS)
        for (const followUpStatus of FOLLOW_UP_STATUSES)
          rows.push({
            tenant_id: tenant.tenantId,
            agent_id: tenant.agentId,
            provider_conversation_id: `today-${run}-${urgency}-${status}-${disposition}-${followUpStatus}`,
            status,
            disposition,
            follow_up_status: followUpStatus,
            urgency,
          });
  const { data, error } = await db.from("calls").insert(rows).select("id, provider_conversation_id, sort_at, status, disposition, follow_up_status, urgency");
  if (error) throw error;
  for (const r of data ?? [])
    all.set(r.id, { sortAt: r.sort_at, status: r.status, disposition: r.disposition, followUpStatus: r.follow_up_status, urgency: r.urgency });
});

afterAll(async () => {
  await deleteTenant(db, tenant.tenantId);
});

async function ids(filter: string): Promise<string[]> {
  const { data, error } = await db.from("calls").select("id").eq("tenant_id", tenant.tenantId).or(filter);
  if (error) throw error;
  return (data ?? []).map((r) => r.id).sort();
}

describe("triage filters match the rule", () => {
  it("seeded all 162 combinations", () => {
    expect(all.size).toBe(162);
  });

  it("NEEDS_OWNER_FILTER equals needsOwner()", async () => {
    const expected = [...all].filter(([, v]) => needsOwner(v)).map(([id]) => id).sort();
    const got = await ids(needsOwnerFilter());
    expect(got).toEqual(expected);
    expect(got).toHaveLength(96); // 42 normal + the 54 urgent rows that are not done
  });

  it("NEEDS_OWNER_FILTER equals needsOwner() once every open call is stale", async () => {
    const later = Date.now() + 3 * 3600 * 1000;
    const expected = [...all].filter(([, v]) => needsOwner(v, later)).map(([id]) => id).sort();
    const got = await ids(needsOwnerFilter(later));
    expect(got).toEqual(expected);
    expect(got).toHaveLength(96 + 9); // plus the 9 normal in_progress rows with no follow-up, one per disposition
  });

  it("HANDLED_FILTER equals isHandled()", async () => {
    const expected = [...all].filter(([, v]) => isHandled(v)).map(([id]) => id).sort();
    const got = await ids(HANDLED_FILTER);
    expect(got).toEqual(expected);
    expect(got).toHaveLength(57); // 30 normal + the 27 urgent rows someone marked done
  });

  it("the two sets are disjoint", async () => {
    const needs = new Set(await ids(needsOwnerFilter()));
    const handled = await ids(HANDLED_FILTER);
    expect(handled.filter((id) => needs.has(id))).toEqual([]);
  });
});

describe("queryToday under a member session", () => {
  const DAY = 24 * 3600 * 1000;
  let a: SyntheticTenant;
  let b: SyntheticTenant;
  let member: Awaited<ReturnType<typeof createMemberSession>>;
  let userIds: string[] = [];
  const run = randomUUID().slice(0, 8);
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600 * 1000).toISOString();

  async function insert(t: SyntheticTenant, rows: Record<string, unknown>[]) {
    const { data, error } = await db
      .from("calls")
      .insert(rows.map((r, i) => ({ tenant_id: t.tenantId, agent_id: t.agentId, provider_conversation_id: `q-${run}-${Math.random().toString(36).slice(2)}-${i}`, ...r })))
      .select("id");
    if (error) throw error;
    return (data ?? []).map((r) => r.id as string);
  }

  async function clear(t: SyntheticTenant) {
    const { error } = await db.from("calls").delete().eq("tenant_id", t.tenantId);
    if (error) throw error;
  }

  beforeAll(async () => {
    a = await createTenant(db, "todayq-a");
    b = await createTenant(db, "todayq-b");
    member = await createMemberSession(db, a.tenantId, "owner");
    userIds = [member.userId];
  });

  afterAll(async () => {
    await deleteTenant(db, a.tenantId);
    await deleteTenant(db, b.tenantId);
    for (const id of userIds) await db.auth.admin.deleteUser(id);
  });

  it("needs tab caps at 50, flags truncation, counts all, newest first", async () => {
    await clear(a);
    const rows = Array.from({ length: 53 }, (_, i) => ({
      status: "completed",
      disposition: "info_only",
      follow_up_status: "needs_action",
      started_at: hoursAgo(i + 1),
    }));
    const created = await insert(a, rows);
    const r = await queryToday(member.client, a.tenantId, { tab: "needs" });
    expect(created).toHaveLength(53);
    expect(r.items).toHaveLength(50);
    expect(r.truncated).toBe(true);
    expect(r.needsCount).toBe(53);
    const times = r.items.map((i) => Date.parse(i.sortAt));
    expect(times).toEqual([...times].sort((x, y) => y - x));
  });

  it("handled tab keeps a 7 day window, relative to now", async () => {
    await clear(a);
    const [old, recent] = await insert(a, [
      { status: "completed", disposition: "info_only", follow_up_status: "done", started_at: new Date(Date.now() - 8 * DAY).toISOString() },
      { status: "completed", disposition: "info_only", follow_up_status: "done", started_at: new Date(Date.now() - 6 * DAY).toISOString() },
    ]);
    const now = await queryToday(member.client, a.tenantId, { tab: "handled" });
    const ids = now.items.map((i) => i.id);
    expect(ids).toContain(recent);
    expect(ids).not.toContain(old);
    const later = await queryToday(member.client, a.tenantId, { tab: "handled", now: Date.now() + 3 * DAY });
    expect(later.items.map((i) => i.id)).not.toContain(recent);
  });

  it("a number search spans all tabs; a short query is not a search", async () => {
    await clear(a);
    const [handled, other] = await insert(a, [
      { status: "completed", disposition: "info_only", follow_up_status: "done", caller_e164: "+15550142001" },
      { status: "completed", disposition: "info_only", follow_up_status: "needs_action", caller_e164: "+15559999999" },
    ]);
    const s = await queryToday(member.client, a.tenantId, { tab: "needs", q: "555 0142" });
    expect(s.searching).toBe(true);
    expect(s.items.map((i) => i.id)).toEqual([handled]);
    const short = await queryToday(member.client, a.tenantId, { tab: "needs", q: "55" });
    expect(short.searching).toBe(false);
    const shortIds = short.items.map((i) => i.id);
    expect(shortIds).toContain(other);
    expect(shortIds).not.toContain(handled);
  });

  it("never returns another tenant's rows", async () => {
    await clear(a);
    await clear(b);
    const [mine] = await insert(a, [{ status: "completed", disposition: "info_only", follow_up_status: "needs_action", caller_e164: "+15550142002" }]);
    await insert(b, [{ status: "completed", disposition: "info_only", follow_up_status: "needs_action", caller_e164: "+15550142003" }]);
    const own = await queryToday(member.client, a.tenantId, { tab: "all" });
    expect(own.items.map((i) => i.id)).toEqual([mine]);
    const search = await queryToday(member.client, a.tenantId, { tab: "all", q: "5550142003" });
    expect(search.items).toHaveLength(0);
    const cross = await queryToday(member.client, b.tenantId, { tab: "all" });
    expect(cross.items).toHaveLength(0);
    expect(cross.needsCount).toBe(0);
    expect(cross.answered7d).toBe(0);
  });

  it("needsCallers counts callers, not calls: one number is one caller, withheld calls never merge", async () => {
    await clear(a);
    await clear(b);
    await insert(a, [
      { status: "completed", disposition: "callback_requested", caller_e164: "+15550142101", caller_withheld: false },
      { status: "completed", disposition: "unknown", caller_e164: "+15550142101", caller_withheld: false },
      { status: "completed", disposition: "unknown", caller_e164: "+15550142102", caller_withheld: false },
      { status: "completed", disposition: "unknown", caller_withheld: true, caller_e164: null },
      { status: "completed", disposition: "unknown", caller_withheld: true, caller_e164: null },
      { status: "completed", disposition: "transferred", caller_e164: "+15550142103", caller_withheld: false },
      { status: "completed", disposition: "spam", caller_e164: "+15550142104", caller_withheld: false },
    ]);
    await insert(b, [{ status: "completed", disposition: "unknown", caller_e164: "+15550142101", caller_withheld: false }]);
    const r = await queryToday(member.client, a.tenantId, { tab: "needs" });
    expect(r.needsCount).toBe(6);
    expect(r.needsCallers).toBe(5);
    const other = await queryToday(member.client, b.tenantId, { tab: "needs" });
    expect(other.needsCallers).toBe(0);
  });

  it("answered7d counts completed calls in the window only, and not spam", async () => {
    await clear(a);
    await insert(a, [
      { status: "completed", disposition: "info_only", follow_up_status: "none", started_at: hoursAgo(2) },
      { status: "completed", disposition: "info_only", follow_up_status: "none", started_at: new Date(Date.now() - 8 * DAY).toISOString() },
      { status: "failed", disposition: "info_only", follow_up_status: "none", started_at: hoursAgo(3) },
      { status: "in_progress", disposition: "info_only", follow_up_status: "none", started_at: hoursAgo(1) },
      { status: "completed", disposition: "spam", follow_up_status: "none", started_at: hoursAgo(2) },
    ]);
    const r = await queryToday(member.client, a.tenantId, { tab: "all" });
    expect(r.answered7d).toBe(1);
  });

  it("set_follow_up_status_many: two overlapping lists in opposite order never deadlock, and undo only touches what it changed (20 rounds)", async () => {
    await clear(a);
    const three = await insert(a, [
      { status: "completed", disposition: "unknown", follow_up_status: "none" },
      { status: "completed", disposition: "unknown", follow_up_status: "needs_action" },
      { status: "completed", disposition: "unknown", follow_up_status: "none" },
    ]);
    const forward = three;
    const backward = [...three].reverse();
    const save = (ids: string[], statuses: string[], onlyIf: string | null) =>
      member.client.rpc("set_follow_up_status_many", { p_tenant_id: a.tenantId, p_call_ids: ids, p_statuses: statuses, ...(onlyIf ? { p_only_if: onlyIf } : {}) });
    for (let round = 0; round < 20; round += 1) {
      const [x, y] = await Promise.all([
        save(forward, forward.map(() => "done"), null),
        save(backward, backward.map(() => "done"), null),
      ]);
      expect(x.error).toBeNull();
      expect(y.error).toBeNull();
      // Between them they changed each call exactly once.
      const changed = [...(x.data as { id: string }[]), ...(y.data as { id: string }[])].map((c) => c.id).sort();
      expect(changed).toEqual([...three].sort());
      // Undo from the record of what was changed.
      const record = (x.data as { id: string; from: string }[]).concat(y.data as { id: string; from: string }[]);
      const undo = await save(record.map((c) => c.id), record.map((c) => c.from), "done");
      expect(undo.error).toBeNull();
      expect((undo.data as unknown[]).length).toBe(3);
    }
    const { data } = await db.from("calls").select("id, follow_up_status").in("id", three);
    expect(Object.fromEntries((data ?? []).map((r) => [r.id, r.follow_up_status]))).toEqual({ [three[0]!]: "none", [three[1]!]: "needs_action", [three[2]!]: "none" });
  });
});
