/**
 * "Delete this customer's records" (P55, UC20): the server action against the local database with signed-in
 * members' own clients. Only who is calling and the cache refresh are replaced; Zod, the role check, the audited
 * function, the recording removal (real private storage) and the answer mapping are the real code.
 * Synthetic tenants, 555-01xx numbers (L-008: only this file's own rows are asserted on).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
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

// A switch for the file removal: "ok" is the real storage; the others stand in for storage failing after the rows are gone.
const storage: { mode: "ok" | "error" | "throw" } = { mode: "ok" };
vi.mock("@/server/supabase-admin", async () => {
  const actual = await vi.importActual<typeof import("@/server/supabase-admin")>("@/server/supabase-admin");
  return {
    ...actual,
    createServiceClient: () => {
      if (storage.mode === "throw") throw new Error("no service client");
      const real = actual.createServiceClient();
      if (storage.mode === "ok") return real;
      return { storage: { from: () => ({ remove: async () => ({ data: null, error: { message: "storage down" } }) }) } };
    },
  };
});

const { deleteCustomerRecords } = await import("@/modules/customers/actions");

const db = serviceClient();
const userIds: string[] = [];
let tenantA: SyntheticTenant;
let tenantB: SyntheticTenant;
let ownerA: Caller;
let managerA: Caller;
let staffA: Caller;
let ownerB: Caller;

interface Customer {
  contactId: string;
  callId: string;
  key: string;
  leadId: string;
  visitId: string;
}

const must = <T>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as NonNullable<T>;
};

/** One customer with a call (recording, transcript, feedback), a job, a note, a synced visit and a caller text. */
async function seed(t: SyntheticTenant, name: string, phone: string): Promise<Customer> {
  const contactId = must(await db.from("contacts").insert({ tenant_id: t.tenantId, name, phone_e164: phone }).select("id").single(), "contact").id as string;
  const callId = randomUUID();
  const key = `${t.tenantId}/${callId}/audio.wav`;
  must(await db.from("calls").insert({
    id: callId, tenant_id: t.tenantId, agent_id: t.agentId, provider_conversation_id: `del-${callId}`, status: "completed",
    caller_e164: phone, summary: `${name} summary`, contact_id: contactId, audio_object_key: key, recording_state: "available",
  }), "call");
  must(await db.storage.from("recordings").upload(key, new Uint8Array([1, 2, 3]), { contentType: "audio/wav", upsert: true }), "upload");
  must(await db.from("transcript_turns").insert({ tenant_id: t.tenantId, call_id: callId, seq: 1, speaker: "caller", text: `${name} said hello` }), "turn");
  must(await db.from("call_feedback").insert({ tenant_id: t.tenantId, call_id: callId, reason: "other" }), "feedback");
  const leadId = must(await db.from("leads").insert({ tenant_id: t.tenantId, contact_id: contactId, source_call_id: callId }).select("id").single(), "lead").id as string;
  must(await db.from("contact_events").insert({ tenant_id: t.tenantId, contact_id: contactId, kind: "note", body: `${name} note` }), "note");
  const staffId = must(await db.from("staff").insert({ tenant_id: t.tenantId, name: `${name} staff (synthetic)` }).select("id").single(), "staff").id as string;
  const typeId = must(
    await db.from("appointment_types").insert({ tenant_id: t.tenantId, name: `${name} type`, duration_minutes: 60, min_lead_minutes: 120, horizon_days: 90 }).select("id").single(),
    "type",
  ).id as string;
  const start = new Date(Date.now() + 3 * 86_400_000);
  const end = new Date(start.getTime() + 3_600_000);
  const visitId = must(
    await db.from("appointments").insert({
      tenant_id: t.tenantId, staff_id: staffId, appointment_type_id: typeId, contact_id: contactId, lead_id: leadId, starts_at: start.toISOString(),
      ends_at: end.toISOString(), block_start: start.toISOString(), block_end: end.toISOString(), status: "confirmed", created_by_kind: "user",
      sync_version: 1, synced_version: 1,
    }).select("id").single(),
    "visit",
  ).id as string;
  must(await db.from("caller_texts").insert({
    tenant_id: t.tenantId, kind: "caller_confirmation", call_id: callId, appointment_id: visitId, to_e164: phone, status: "sent",
    template_version: "caller-v1", dedupe_key: `del-${visitId}`, visit_starts_at: start.toISOString(), appointment_version: 1,
  }), "text");
  return { contactId, callId, key, leadId, visitId };
}

const count = async (table: string, col: string, id: string) => {
  const { count: n, error } = await db.from(table).select("*", { count: "exact", head: true }).eq(col, id);
  if (error) throw new Error(`${table}: ${error.message}`);
  return n ?? 0;
};
const stored = async (key: string) => {
  const slash = key.lastIndexOf("/");
  const { data } = await db.storage.from("recordings").list(key.slice(0, slash));
  return (data ?? []).some((o) => o.name === key.slice(slash + 1));
};

async function everythingOf(c: Customer): Promise<Record<string, number | boolean | null>> {
  return {
    contact: await count("contacts", "id", c.contactId),
    call: await count("calls", "id", c.callId),
    turns: await count("transcript_turns", "call_id", c.callId),
    feedback: await count("call_feedback", "call_id", c.callId),
    lead: await count("leads", "id", c.leadId),
    notes: await count("contact_events", "contact_id", c.contactId),
    visit: await count("appointments", "id", c.visitId),
    texts: await count("caller_texts", "appointment_id", c.visitId),
    recording: await stored(c.key),
  };
}
const ALL_THERE = { contact: 1, call: 1, turns: 1, feedback: 1, lead: 1, notes: 1, visit: 1, texts: 1, recording: true };
const ALL_GONE = { contact: 0, call: 0, turns: 0, feedback: 0, lead: 0, notes: 0, visit: 0, texts: 0, recording: false };

beforeAll(async () => {
  tenantA = await createTenant(db, "cust-delete-a");
  tenantB = await createTenant(db, "cust-delete-b");
  const mk = async (tenantId: string, role: MemberRole): Promise<Caller> => {
    const s = await createMemberSession(db, tenantId, role);
    userIds.push(s.userId);
    return { client: s.client, userId: s.userId, role };
  };
  ownerA = await mk(tenantA.tenantId, "owner");
  managerA = await mk(tenantA.tenantId, "manager");
  staffA = await mk(tenantA.tenantId, "staff");
  ownerB = await mk(tenantB.tenantId, "owner");
});

afterAll(async () => {
  await deleteTenant(db, tenantA.tenantId);
  await deleteTenant(db, tenantB.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("deleteCustomerRecords", () => {
  it("is refused for a manager and for staff (action and database), and nothing is deleted", async () => {
    const target = await seed(tenantA, "Refused Rae", "+15550170001");
    for (const who of [managerA, staffA]) {
      state.caller = who;
      state.tenantId = tenantA.tenantId;
      expect(await deleteCustomerRecords({ tenantId: state.tenantId, contactId: target.contactId })).toEqual({ ok: false, code: "forbidden" });
      // The database says no on its own, past the action's check.
      const direct = await who.client.rpc("contact_delete_records", { p_tenant_id: tenantA.tenantId, p_contact_id: target.contactId });
      expect(direct.error).toBeNull();
      expect(direct.data).toBeNull();
    }
    expect(await everythingOf(target)).toEqual(ALL_THERE);
  });

  it("is refused for the owner of another business, and nothing is deleted", async () => {
    const target = await seed(tenantA, "Cross Cleo", "+15550170002");
    state.caller = ownerB;
    state.tenantId = tenantB.tenantId;
    expect(await deleteCustomerRecords({ tenantId: state.tenantId, contactId: target.contactId })).toEqual({ ok: false, code: "not_found" });
    // Naming business A while signed in to B is refused by the database as well.
    const direct = await ownerB.client.rpc("contact_delete_records", { p_tenant_id: tenantA.tenantId, p_contact_id: target.contactId });
    expect(direct.data).toBeNull();
    expect(await everythingOf(target)).toEqual(ALL_THERE);
  });

  it("rejects a malformed id before anything runs", async () => {
    state.caller = ownerA;
    state.tenantId = tenantA.tenantId;
    expect(await deleteCustomerRecords({ tenantId: state.tenantId, contactId: "not-a-uuid" })).toEqual({ ok: false, code: "invalid" });
  });

  it("deletes the customer's records and recording, keeps every other customer's, and says what stays on the calendar", async () => {
    const target = await seed(tenantA, "Gone Gail", "+15550170003");
    const sameBusiness = await seed(tenantA, "Stays Sol", "+15550170004");
    const otherBusiness = await seed(tenantB, "Stays Bea", "+15550170005");
    state.caller = ownerA;
    state.tenantId = tenantA.tenantId;

    const r = await deleteCustomerRecords({ tenantId: state.tenantId, contactId: target.contactId });
    expect(r).toEqual({
      ok: true,
      deleted: { customers: 1, calls: 1, callsKeptBlank: 0, transcriptTurns: 1, texts: 1, jobs: 1, visits: 1, notes: 1 },
      calendarEventsLeft: 1,
      recordingsNotRemoved: 0,
    });
    expect(await everythingOf(target)).toEqual(ALL_GONE);
    expect(await everythingOf(sameBusiness)).toEqual(ALL_THERE);
    expect(await everythingOf(otherBusiness)).toEqual(ALL_THERE);

    // The audit row holds counts only.
    const { data: audit } = await db.from("audit_log").select("actor_user_id, resource_id, metadata").eq("tenant_id", tenantA.tenantId).eq("action", "contact.records_deleted");
    expect(audit).toHaveLength(1);
    expect(audit![0]!.actor_user_id).toBe(ownerA.userId);
    expect(audit![0]!.resource_id).toBe(target.contactId);
    expect(JSON.stringify(audit![0]!.metadata)).not.toMatch(/Gail|\+1555|audio|del-/);

    // Asked twice: the second finds nothing and writes nothing.
    expect(await deleteCustomerRecords({ tenantId: state.tenantId, contactId: target.contactId })).toEqual({ ok: false, code: "not_found" });
    const { data: again } = await db.from("audit_log").select("id").eq("tenant_id", tenantA.tenantId).eq("action", "contact.records_deleted");
    expect(again).toHaveLength(1);
  });

  it("removes the file of a copy that was still pending (fixed key), in one call", async () => {
    const target = await seed(tenantA, "Pending Pru", "+15550170006");
    const callId = randomUUID();
    const key = `${tenantA.tenantId}/${callId}/audio.wav`;
    must(await db.from("calls").insert({
      id: callId, tenant_id: tenantA.tenantId, agent_id: tenantA.agentId, provider_conversation_id: `del-${callId}`, status: "completed",
      contact_id: target.contactId, recording_state: "pending",
    }), "pending call");
    must(await db.storage.from("recordings").upload(key, new Uint8Array([1]), { contentType: "audio/wav", upsert: true }), "upload");
    state.caller = ownerA;
    state.tenantId = tenantA.tenantId;
    const r = await deleteCustomerRecords({ tenantId: state.tenantId, contactId: target.contactId });
    expect(r).toMatchObject({ ok: true, deleted: { calls: 2 }, recordingsNotRemoved: 0 });
    expect(await stored(key)).toBe(false);
    expect(await stored(target.key)).toBe(false);
  });

  it.each(["error", "throw"] as const)("a file removal that fails (%s) after the rows are gone still answers ok and counts the files left", async (mode) => {
    const target = await seed(tenantA, `Stuck Stu ${mode}`, mode === "error" ? "+15550170007" : "+15550170008");
    state.caller = ownerA;
    state.tenantId = tenantA.tenantId;
    storage.mode = mode;
    try {
      const r = await deleteCustomerRecords({ tenantId: state.tenantId, contactId: target.contactId });
      expect(r).toMatchObject({ ok: true, deleted: { customers: 1, calls: 1 }, recordingsNotRemoved: 1 });
    } finally {
      storage.mode = "ok";
    }
    expect(await count("contacts", "id", target.contactId)).toBe(0);
    expect(await stored(target.key)).toBe(true);
    await db.storage.from("recordings").remove([target.key]);
  });

  it("a call with no customer, reached through the customer's job, goes too (withheld number, callback given)", async () => {
    const target = await seed(tenantA, "Withheld Wen", "+15550170009");
    const callId = randomUUID();
    const conv = `del-${callId}`;
    must(await db.from("calls").insert({
      id: callId, tenant_id: tenantA.tenantId, agent_id: tenantA.agentId, provider_conversation_id: conv, status: "completed", caller_withheld: true,
      summary: "Wen call", contact_id: null,
    }), "withheld call");
    must(await db.from("leads").update({ source_call_id: callId, source_conversation_id: conv }).eq("id", target.leadId), "job");
    must(await db.from("tool_calls").insert({ tenant_id: tenantA.tenantId, provider_conversation_id: conv, tool: "callback", request_key: `rk-${callId}`, lang: "en", result: { callback: "+15550170009" } }), "tool call");
    state.caller = ownerA;
    state.tenantId = tenantA.tenantId;
    expect(await deleteCustomerRecords({ tenantId: state.tenantId, contactId: target.contactId })).toMatchObject({ ok: true, deleted: { calls: 2, callsKeptBlank: 0 } });
    expect(await count("calls", "id", callId)).toBe(0);
    expect(await count("tool_calls", "provider_conversation_id", conv)).toBe(0);
  });
});
