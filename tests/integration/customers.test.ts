/**
 * Customers (S1 P1) under MEMBER sessions on the test's own synthetic tenants, against the local
 * Supabase stack. Every row asserted on belongs to this file's tenants (L-008). 555-01xx numbers only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { getCustomer, listCustomers, listMembers } from "@/modules/customers/queries";
import { currentLead, customerNeedsYou } from "@/modules/customers/triage";
import { STAGES, type Stage } from "@/modules/customers/types";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const TODAY = "2026-12-09";
type Session = Awaited<ReturnType<typeof createMemberSession>>;

let a: SyntheticTenant;
let b: SyntheticTenant;
let owner: Session;
let staff: Session;
let ownerB: Session;
const userIds: string[] = [];

beforeAll(async () => {
  a = await createTenant(db, "cust-a");
  b = await createTenant(db, "cust-b");
  owner = await createMemberSession(db, a.tenantId, "owner");
  staff = await createMemberSession(db, a.tenantId, "staff");
  ownerB = await createMemberSession(db, b.tenantId, "owner");
  userIds.push(owner.userId, staff.userId, ownerB.userId);
});

afterAll(async () => {
  await deleteTenant(db, a.tenantId);
  await deleteTenant(db, b.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

async function rpc<T>(client: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<{ data: T | null; error: { code?: string; message?: string } | null }> {
  const { data, error } = await client.rpc(fn, args);
  return { data: data as T | null, error };
}

describe("no silent overwrite: two sessions, one customer", () => {
  it("refuses the second save of customer details, job details and a next step, and changes nothing", async () => {
    const t = a.tenantId;
    const made = await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Two Sessions", p_phone_e164: "+15550140088", p_email: null, p_address: null });
    const contactId = made.data!;
    const leadId = (await rpc<string>(owner.client, "lead_create", { p_tenant_id: t, p_contact_id: contactId, p_scope: "First scope" })).data!;
    // Both sessions open their forms on this version.
    const c0 = (await getCustomer(owner.client, t, contactId))!;
    const contactVersion = c0.contact.version;
    const leadVersion = c0.leads[0]!.version;

    // Session one saves all three.
    expect((await rpc(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: contactId, p_name: "Two Sessions", p_phone_e164: "+15550140088", p_email: null, p_address: "One Road", p_expected_version: contactVersion })).error).toBeNull();
    expect((await rpc(owner.client, "lead_save_details", { p_tenant_id: t, p_lead_id: leadId, p_scope: "Owner scope", p_site_address: null, p_timeline: null, p_budget_note: null, p_expected_version: leadVersion })).error).toBeNull();
    const afterDetails = (await getCustomer(owner.client, t, contactId))!.leads[0]!.version;
    expect((await rpc(owner.client, "lead_set_next_step", { p_tenant_id: t, p_lead_id: leadId, p_text: "Owner step", p_due: null, p_expected_version: afterDetails })).error).toBeNull();

    // Session two (staff) saves against the versions it loaded: all refused with stale_version.
    const refused = [
      await rpc(staff.client, "contact_save", { p_tenant_id: t, p_contact_id: contactId, p_name: "Two Sessions", p_phone_e164: "+15550140088", p_email: null, p_address: "Staff Road", p_expected_version: contactVersion }),
      await rpc(staff.client, "lead_save_details", { p_tenant_id: t, p_lead_id: leadId, p_scope: "Staff scope", p_site_address: null, p_timeline: null, p_budget_note: null, p_expected_version: leadVersion }),
      await rpc(staff.client, "lead_set_next_step", { p_tenant_id: t, p_lead_id: leadId, p_text: "Staff step", p_due: null, p_expected_version: leadVersion }),
    ];
    for (const r of refused) expect(r.error).toMatchObject({ code: "55006", message: "stale_version" });
    const after = (await getCustomer(owner.client, t, contactId))!;
    expect(after.contact.address).toBe("One Road");
    expect(after.leads[0]).toMatchObject({ scope: "Owner scope", nextStep: "Owner step" });

    // Having read the current values, session two can save on purpose.
    const ok = await rpc(staff.client, "lead_save_details", { p_tenant_id: t, p_lead_id: leadId, p_scope: "Staff scope", p_site_address: null, p_timeline: null, p_budget_note: null, p_expected_version: after.leads[0]!.version });
    // A save answers with the version the row is at afterwards (C1): the form holds that from then on.
    expect(ok.data).toBe(after.leads[0]!.version + 1);
    expect((await getCustomer(owner.client, t, contactId))!.leads[0]!.version).toBe(ok.data);
  });
});

describe("Done clears only the step the person saw (F1)", () => {
  it("refuses a stale Done, keeps the colleague's step, and lets the Done and its Undo work on the current step", async () => {
    const t = a.tenantId;
    const contactId = (await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Stale Done", p_phone_e164: "+15550140089", p_email: null, p_address: null })).data!;
    const leadId = (await rpc<string>(owner.client, "lead_create", { p_tenant_id: t, p_contact_id: contactId, p_scope: "Done scope" })).data!;
    // Alice (staff) loads the screen: the next step reads "Call back", due today.
    expect((await rpc(owner.client, "lead_set_next_step", { p_tenant_id: t, p_lead_id: leadId, p_text: "Call back", p_due: TODAY })).error).toBeNull();
    // Bob (owner) saves a different step. Alice's screen has not refreshed.
    expect((await rpc(owner.client, "lead_set_next_step", { p_tenant_id: t, p_lead_id: leadId, p_text: "Send quote Friday", p_due: null })).error).toBeNull();

    const before = (await getCustomer(owner.client, t, contactId))!.leads[0]!;
    const stale = await rpc(staff.client, "lead_complete_next_step", { p_tenant_id: t, p_lead_id: leadId, p_expected_text: "Call back", p_expected_due: TODAY });
    expect(stale.error).toMatchObject({ code: "55006", message: "stale_version" });
    const same = await rpc(staff.client, "lead_complete_next_step", { p_tenant_id: t, p_lead_id: leadId, p_expected_text: "Send quote Friday", p_expected_due: TODAY });
    expect(same.error).toMatchObject({ code: "55006", message: "stale_version" });
    // Bob's step is still there and the refused Done moved nothing.
    const after = (await getCustomer(owner.client, t, contactId))!.leads[0]!;
    expect(after).toMatchObject({ nextStep: "Send quote Friday", nextStepDue: null });
    expect(after.version).toBe(before.version);

    // Done on the step it shows works, and its Undo (set again, no version) still works.
    const done = await rpc<{ text: string; due: string | null; version: number }>(staff.client, "lead_complete_next_step", { p_tenant_id: t, p_lead_id: leadId, p_expected_text: "Send quote Friday", p_expected_due: null });
    expect(done.error).toBeNull();
    expect(done.data).toMatchObject({ text: "Send quote Friday", due: null });
    expect((await getCustomer(owner.client, t, contactId))!.leads[0]).toMatchObject({ nextStep: null, nextStepDue: null });
    expect((await rpc(staff.client, "lead_set_next_step", { p_tenant_id: t, p_lead_id: leadId, p_text: done.data!.text, p_due: done.data!.due })).error).toBeNull();
    expect((await getCustomer(owner.client, t, contactId))!.leads[0]).toMatchObject({ nextStep: "Send quote Friday", nextStepDue: null });
  });
});

describe("a merge keeps every number (A6)", () => {
  it("shows both numbers on the kept customer, finds it by either, matches a call from either, and a separate undoes it", async () => {
    const t = a.tenantId;
    const secret = process.env.PHONIC_WEBHOOK_SECRET!;
    const keep = (await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Kept Karen", p_phone_e164: "+15550180001", p_email: null, p_address: null })).data!;
    const dup = (await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: null, p_phone_e164: "+15550180002", p_email: null, p_address: null })).data!;
    expect((await rpc(owner.client, "contact_merge", { p_tenant_id: t, p_from_id: dup, p_into_id: keep })).data).toBe(true);

    const merged = (await getCustomer(owner.client, t, keep))!;
    expect(merged.contact.phoneE164).toBe("+15550180001");
    expect(merged.otherPhones).toEqual(["+15550180002"]);
    expect(merged.mergedStates).toEqual({ [dup]: keep });

    const byOther = await listCustomers(owner.client, t, { filter: "all", today: TODAY, q: "555 0180002", limit: 100 });
    expect(byOther.items.map((i) => i.id)).toEqual([keep]);
    const byOwn = await listCustomers(owner.client, t, { filter: "all", today: TODAY, q: "5550180001", limit: 100 });
    expect(byOwn.items.map((i) => i.id)).toEqual([keep]);

    // A call from the merged customer's number lands on the kept customer.
    const conv = conversationId();
    const body = JSON.stringify(endedPayload({ conversationId: conv, agentId: a.providerAgentId, projectId: a.providerProjectId, from: "+15550180002" }));
    expect((await ingestPhonicWebhook(body, signedHeaders(body, secret))).status).toBe(200);
    for (let i = 0; i < 10; i += 1) if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) break;
    const { data: call } = await db.from("calls").select("contact_id").eq("provider_conversation_id", conv).single();
    expect(call!.contact_id).toBe(keep);

    // Undoing the merge from the history gives the number back to the customer it came from.
    expect((await rpc(owner.client, "contact_unmerge", { p_tenant_id: t, p_from_id: dup })).data).toBe(true);
    const after = (await getCustomer(owner.client, t, keep))!;
    expect(after.otherPhones).toEqual([]);
    expect(after.mergedStates).toEqual({ [dup]: null });
  });
});


describe("a merged-away number stays taken (C3)", () => {
  it("refuses it for a new customer and for an edit, names the kept customer, and gives it back on undo", async () => {
    const t = a.tenantId;
    const keep = (await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Kept Kim", p_phone_e164: "+15550180011", p_email: null, p_address: null })).data!;
    const dup = (await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: null, p_phone_e164: "+15550180012", p_email: null, p_address: null })).data!;
    const other = (await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Other Omar", p_phone_e164: "+15550180013", p_email: null, p_address: null })).data!;
    expect((await rpc(owner.client, "contact_merge", { p_tenant_id: t, p_from_id: dup, p_into_id: keep })).data).toBe(true);

    const fresh = await owner.client.rpc("contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Taker", p_phone_e164: "+15550180012", p_email: null, p_address: null });
    expect(fresh.error).toMatchObject({ code: "23505", message: "phone_in_use", details: keep });
    const edit = await owner.client.rpc("contact_save", { p_tenant_id: t, p_contact_id: other, p_name: "Other Omar", p_phone_e164: "+15550180012", p_email: null, p_address: null });
    expect(edit.error).toMatchObject({ code: "23505", message: "phone_in_use", details: keep });
    expect((await getCustomer(owner.client, t, keep))!.otherPhones).toEqual(["+15550180012"]);

    // After the undo the number belongs to the restored customer again, and a new customer cannot have it either.
    expect((await rpc(owner.client, "contact_unmerge", { p_tenant_id: t, p_from_id: dup })).data).toBe(true);
    const again = await owner.client.rpc("contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Taker", p_phone_e164: "+15550180012", p_email: null, p_address: null });
    expect(again.error).toMatchObject({ code: "23505", message: "phone_in_use", details: dup });
    expect((await getCustomer(owner.client, t, dup))!.contact.phoneE164).toBe("+15550180012");
  });
});

describe("one customer, start to finish, through the RPCs", () => {
  it("creates, works a job, takes notes, and the history tells it newest first", async () => {
    const t = a.tenantId;
    const created = await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Casey Mason", p_phone_e164: "+15550140001", p_email: null, p_address: null });
    expect(created.error).toBeNull();
    const contactId = created.data!;

    const job = await rpc<string>(owner.client, "lead_create", { p_tenant_id: t, p_contact_id: contactId, p_scope: "Fix the porch" });
    const leadId = job.data!;
    expect(job.data).toBeTruthy();

    expect((await rpc(owner.client, "lead_set_stage", { p_tenant_id: t, p_lead_id: leadId, p_stage: "contacted" })).data).toBe(true);
    expect((await rpc(owner.client, "lead_set_next_step", { p_tenant_id: t, p_lead_id: leadId, p_text: "Call back", p_due: TODAY })).data).toEqual(expect.any(Number));
    expect((await rpc(owner.client, "lead_assign", { p_tenant_id: t, p_lead_id: leadId, p_user_id: staff.userId })).data).toBe(true);
    expect((await rpc(owner.client, "lead_save_details", { p_tenant_id: t, p_lead_id: leadId, p_scope: "Fix the porch", p_site_address: "4 Test Lane", p_timeline: "This month", p_budget_note: null })).data).toEqual(expect.any(Number));
    const note = await rpc<string>(staff.client, "contact_note_add", { p_tenant_id: t, p_contact_id: contactId, p_lead_id: leadId, p_body: "Prefers mornings" });
    expect(note.data).toBeTruthy();
    expect((await rpc(staff.client, "contact_note_edit", { p_tenant_id: t, p_event_id: note.data, p_body: "Prefers early mornings" })).data).toBe(true);
    expect((await rpc(owner.client, "lead_complete_next_step", { p_tenant_id: t, p_lead_id: leadId, p_expected_text: "Call back", p_expected_due: TODAY })).data).toEqual({ text: "Call back", due: TODAY, version: expect.any(Number) });
    const gone = await rpc<string>(staff.client, "contact_note_add", { p_tenant_id: t, p_contact_id: contactId, p_lead_id: null, p_body: "Wrong customer" });
    expect((await rpc(staff.client, "contact_note_delete", { p_tenant_id: t, p_event_id: gone.data })).data).toBe(true);

    const detail = await getCustomer(owner.client, t, contactId);
    expect(detail?.contact).toMatchObject({ name: "Casey Mason", phoneE164: "+15550140001", mergedIntoId: null });
    expect(detail?.leads).toHaveLength(1);
    expect(detail?.leads[0]).toMatchObject({ stage: "contacted", scope: "Fix the porch", siteAddress: "4 Test Lane", timeline: "This month", budgetNote: null, assignedUserId: staff.userId, nextStep: null, nextStepDue: null });
    const kinds = detail!.history.map((h) => h.kind);
    expect(kinds).toEqual(expect.arrayContaining(["details_changed", "job_created", "stage_changed", "next_step_set", "assigned", "note", "next_step_done"]));
    expect(detail!.history.filter((h) => h.kind === "note").map((h) => h.body)).toEqual(["Prefers early mornings"]);
    const times = detail!.history.map((h) => Date.parse(h.createdAt));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    expect(detail!.members.map((m) => m.userId).sort()).toEqual([owner.userId, staff.userId].sort());

    expect((await rpc(staff.client, "contact_note_restore", { p_tenant_id: t, p_event_id: gone.data })).data).toBe(true);
    const again = await getCustomer(owner.client, t, contactId);
    expect(again!.history.filter((h) => h.kind === "note")).toHaveLength(2);
  });

  it("tells phone_in_use apart from invalid input and from not found", async () => {
    const t = a.tenantId;
    const first = await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Dana", p_phone_e164: "+15550140002", p_email: null, p_address: null });
    const clash = await rpc(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Dana Two", p_phone_e164: "+15550140002", p_email: null, p_address: null });
    expect(clash.error).toMatchObject({ code: "23505", message: "phone_in_use" });
    const bad = await rpc(owner.client, "lead_set_stage", { p_tenant_id: t, p_lead_id: randomUUID(), p_stage: "archived" });
    expect(bad.error?.code).toBe("22023");
    const unknown = await rpc(owner.client, "lead_set_stage", { p_tenant_id: t, p_lead_id: randomUUID(), p_stage: "won" });
    expect(unknown).toEqual({ data: false, error: null });
    expect(first.data).toBeTruthy();
  });

  it("merges and unmerges under owner, refuses staff, and the merged customer leaves the list", async () => {
    const t = a.tenantId;
    const mk = async (name: string | null, phone: string) =>
      (await rpc<string>(owner.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: name, p_phone_e164: phone, p_email: null, p_address: null })).data!;
    const keep = await mk("Merge Keep", "+15550140003");
    const dup = await mk(null, "+15550140004");
    const lead = (await rpc<string>(owner.client, "lead_create", { p_tenant_id: t, p_contact_id: dup, p_scope: "Dup job" })).data!;

    expect((await rpc(staff.client, "contact_merge", { p_tenant_id: t, p_from_id: dup, p_into_id: keep })).data).toBe(false);
    expect((await rpc(owner.client, "contact_merge", { p_tenant_id: t, p_from_id: dup, p_into_id: keep })).data).toBe(true);
    // The merged customer is not listed on its own; its number finds the customer it was merged into.
    let list = await listCustomers(owner.client, t, { filter: "all", q: "0140004", today: TODAY });
    expect(list.items.map((i) => i.id)).toEqual([keep]);
    expect((await getCustomer(owner.client, t, keep))!.leads.map((l) => l.id)).toEqual([lead]);
    expect((await getCustomer(owner.client, t, dup))!.contact.mergedIntoId).toBe(keep);

    expect((await rpc(owner.client, "contact_unmerge", { p_tenant_id: t, p_from_id: dup })).data).toBe(true);
    list = await listCustomers(owner.client, t, { filter: "all", q: "0140004", today: TODAY });
    expect(list.items.map((i) => i.id)).toEqual([dup]);
    expect((await getCustomer(owner.client, t, dup))!.leads.map((l) => l.id)).toEqual([lead]);
    expect((await getCustomer(owner.client, t, keep))!.leads).toHaveLength(0);
  });
});

describe("listCustomers", () => {
  let tenant: SyntheticTenant;
  let member: Session;
  let outsider: Session;
  const cases: { id: string; name: string; stage: Stage; step: string | null; due: string | null }[] = [];

  beforeAll(async () => {
    tenant = await createTenant(db, "cust-list");
    member = await createMemberSession(db, tenant.tenantId, "staff");
    outsider = await createMemberSession(db, a.tenantId, "staff");
    userIds.push(member.userId, outsider.userId);
    const variants: [string | null, string | null][] = [
      [null, null],
      ["Call back", null],
      ["Call back", "2026-12-08"],
      ["Call back", TODAY],
      ["Call back", "2026-12-10"],
    ];
    let n = 0;
    for (const stage of STAGES) {
      for (const [step, due] of variants) {
        n += 1;
        const { data: c, error } = await db
          .from("contacts")
          .insert({ tenant_id: tenant.tenantId, name: `Triage ${stage} ${n}`, phone_e164: `+1555015${String(n).padStart(4, "0")}`, last_activity_at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString() })
          .select("id")
          .single();
        if (error) throw error;
        const { error: le } = await db.from("leads").insert({ tenant_id: tenant.tenantId, contact_id: c.id, stage, next_step: step, next_step_due: due });
        if (le) throw le;
        cases.push({ id: c.id, name: `Triage ${stage} ${n}`, stage, step, due });
      }
    }
  });

  afterAll(async () => {
    await deleteTenant(db, tenant.tenantId);
  });

  it("the needs filter selects exactly what customerNeedsYou says, across all stage and next-step combinations", async () => {
    const expected = cases.filter((c) => customerNeedsYou({ stage: c.stage, nextStep: c.step, nextStepDue: c.due }, TODAY)).map((c) => c.id).sort();
    const got = await listCustomers(member.client, tenant.tenantId, { filter: "needs", today: TODAY, limit: 100 });
    expect(got.items.map((i) => i.id).sort()).toEqual(expected);
    expect(expected.length).toBeGreaterThan(5);
    expect(expected.length).toBeLessThan(cases.length);
    expect(got.needsCount).toBe(expected.length);
    const all = await listCustomers(member.client, tenant.tenantId, { filter: "all", today: TODAY, limit: 100 });
    expect(all.items).toHaveLength(cases.length);
    expect(all.needsCount).toBe(expected.length);
  });

  it("uses the current job: the open job that most needs attention, not a newer closed one, and an older overdue job still counts", async () => {
    const t = tenant.tenantId;
    const mkContact = async (name: string, phone: string) =>
      (await db.from("contacts").insert({ tenant_id: t, name, phone_e164: phone }).select("id").single()).data!.id as string;
    const x = await mkContact("Current X", "+15550160001");
    const y = await mkContact("Current Y", "+15550160002");
    const z = await mkContact("Current Z", "+15550160003");
    // Far dates keep this true whatever day the database thinks it is: 2020 is overdue, 2099 is not.
    const rows = [
      { tenant_id: t, contact_id: x, stage: "new", next_step: null, next_step_due: null, created_at: "2026-11-01T00:00:00Z" },
      { tenant_id: t, contact_id: x, stage: "won", next_step: null, next_step_due: null, created_at: "2026-12-01T00:00:00Z" },
      // Y: the OLDER job is overdue, the newer one is planned. The overdue one is current and Y needs you.
      { tenant_id: t, contact_id: y, stage: "quoted", next_step: "Chase", next_step_due: "2020-01-01", created_at: "2026-11-01T00:00:00Z" },
      { tenant_id: t, contact_id: y, stage: "contacted", next_step: "Call", next_step_due: "2099-01-01", created_at: "2026-12-02T00:00:00Z" },
      // Z: nothing overdue; the job with no next step beats the planned one, though the planned one is newer.
      { tenant_id: t, contact_id: z, stage: "contacted", next_step: null, next_step_due: null, created_at: "2026-11-01T00:00:00Z" },
      { tenant_id: t, contact_id: z, stage: "contacted", next_step: "Call", next_step_due: "2099-01-01", created_at: "2026-12-02T00:00:00Z" },
    ];
    expect((await db.from("leads").insert(rows)).error).toBeNull();
    const list = await listCustomers(member.client, t, { filter: "needs", today: TODAY, q: "Current", limit: 100 });
    // A search ignores the filter, so all appear; the current jobs are what differ.
    const byName = new Map(list.items.map((i) => [i.name, i]));
    expect(byName.get("Current X")!.current).toMatchObject({ stage: "new" });
    expect(byName.get("Current Y")!.current).toMatchObject({ stage: "quoted", nextStep: "Chase" });
    expect(byName.get("Current Z")!.current).toMatchObject({ stage: "contacted", nextStep: null });
    const needs = await listCustomers(member.client, t, { filter: "needs", today: TODAY, limit: 100 });
    expect(needs.items.map((i) => i.name)).toContain("Current X");
    expect(needs.items.map((i) => i.name)).toContain("Current Y");
    expect(needs.items.map((i) => i.name)).not.toContain("Current Z");
    // The database and currentLead() agree on every one of them.
    for (const [contactId, name] of [[x, "Current X"], [y, "Current Y"], [z, "Current Z"]] as const) {
      const detail = await getCustomer(member.client, t, contactId);
      expect(currentLead(detail!.leads, TODAY)?.id, `${name}: view and currentLead pick the same job`).toBe(byName.get(name)!.current!.id);
    }
    const detailY = await getCustomer(member.client, t, y);
    expect(customerNeedsYou(currentLead(detailY!.leads, TODAY), TODAY)).toBe(true);
  });

  it("searches by name (any case) and by 3 or more digits, whatever the chip, newest activity first", async () => {
    const t = tenant.tenantId;
    const byName = await listCustomers(member.client, t, { filter: "needs", today: TODAY, q: "TRIAGE WON", limit: 100 });
    expect(byName.searching).toBe(true);
    expect(byName.items.length).toBe(5);
    expect(byName.items.every((i) => i.name?.startsWith("Triage won"))).toBe(true);
    const times = byName.items.map((i) => Date.parse(i.lastActivityAt));
    expect(times).toEqual([...times].sort((p, q) => q - p));
    const byDigits = await listCustomers(member.client, t, { filter: "needs", today: TODAY, q: "(555) 015-0001", limit: 100 });
    expect(byDigits.items.map((i) => i.phoneE164)).toEqual(["+15550150001"]);
    const short = await listCustomers(member.client, t, { filter: "all", today: TODAY, q: "55", limit: 100 });
    expect(short.searching).toBe(true);
    expect(short.items).toHaveLength(0);
    const weird = await listCustomers(member.client, t, { filter: "all", today: TODAY, q: "a,b)(*%_", limit: 100 });
    expect(weird.items).toHaveLength(0);
  });

  it("keeps apostrophes in a name search (O'Brien is found by o'brien)", async () => {
    const t = tenant.tenantId;
    const made = await rpc<string>(member.client, "contact_save", { p_tenant_id: t, p_contact_id: null, p_name: "Rory O'Brien", p_phone_e164: "+15550140077", p_email: null, p_address: null });
    expect(made.error).toBeNull();
    const typed = await listCustomers(member.client, t, { filter: "needs", today: TODAY, q: "o'brien", limit: 100 });
    expect(typed.items.map((i) => i.name)).toEqual(["Rory O'Brien"]);
    const curly = await listCustomers(member.client, t, { filter: "needs", today: TODAY, q: "O\u2019Brien", limit: 100 });
    expect(curly.items.map((i) => i.name)).toEqual(["Rory O'Brien"]);
  });

  it("caps the list and says so", async () => {
    const r = await listCustomers(member.client, tenant.tenantId, { filter: "all", today: TODAY, limit: 7 });
    expect(r.items).toHaveLength(7);
    expect(r.truncated).toBe(true);
  });

  it("never shows another tenant's customers, jobs or history", async () => {
    const foreign = await listCustomers(outsider.client, tenant.tenantId, { filter: "all", today: TODAY, limit: 100 });
    expect(foreign.items).toHaveLength(0);
    expect(foreign.needsCount).toBe(0);
    expect(await getCustomer(outsider.client, tenant.tenantId, cases[0]!.id)).toBeNull();
    expect(await listMembers(outsider.client, tenant.tenantId)).toEqual([]);
    const own = await listCustomers(outsider.client, a.tenantId, { filter: "all", q: "Triage", today: TODAY, limit: 100 });
    expect(own.items).toHaveLength(0);
    const stage = await rpc(outsider.client, "lead_set_stage", { p_tenant_id: tenant.tenantId, p_lead_id: (await db.from("leads").select("id").eq("tenant_id", tenant.tenantId).limit(1).single()).data!.id, p_stage: "lost" });
    expect(stage.data).toBe(false);
    const save = await rpc(outsider.client, "contact_save", { p_tenant_id: tenant.tenantId, p_contact_id: cases[0]!.id, p_name: "Hijack", p_phone_e164: null, p_email: null, p_address: null });
    expect(save.data).toBeNull();
    expect((await db.from("contacts").select("name").eq("id", cases[0]!.id).single()).data!.name).toBe(cases[0]!.name);
  });

  it("a business owner of another tenant gets nothing from this one, and the owner sees the own tenant", async () => {
    const mine = await listCustomers(ownerB.client, b.tenantId, { filter: "all", today: TODAY, limit: 100 });
    expect(mine.items).toHaveLength(0);
    const cross = await listCustomers(ownerB.client, tenant.tenantId, { filter: "all", today: TODAY, limit: 100 });
    expect(cross.items).toHaveLength(0);
  });
});

describe("calls become customers", () => {
  const secret = process.env.PHONIC_WEBHOOK_SECRET!;

  async function deliver(payload: unknown) {
    const body = JSON.stringify(payload);
    return ingestPhonicWebhook(body, signedHeaders(body, secret));
  }
  async function drain() {
    for (let i = 0; i < 10; i += 1) {
      const r = await processInboxBatch({ batch: 50 }, db);
      if (r.claimed === 0) return;
    }
  }
  const snapshot = async (t: string) => {
    const count = async (table: string) => (await db.from(table).select("id", { count: "exact", head: true }).eq("tenant_id", t)).count;
    return [await count("contacts"), await count("leads"), await count("contact_events")];
  };

  it("links an ingested call to a contact, opens a job for a callback, and a replay changes nothing", async () => {
    const t = (await createTenant(db, "cust-calls"));
    try {
      const conv = conversationId();
      const payload = endedPayload({ conversationId: conv, agentId: t.providerAgentId, projectId: t.providerProjectId, from: "+15550170001" });
      expect((await deliver(payload)).status).toBe(200);
      await drain();

      const { data: call } = await db.from("calls").select("id, contact_id, disposition").eq("provider_conversation_id", conv).single();
      expect(call!.contact_id).toBeTruthy();
      const { data: contact } = await db.from("contacts").select("name, phone_e164").eq("id", call!.contact_id).single();
      expect(contact).toEqual({ name: null, phone_e164: "+15550170001" });
      expect((await db.from("leads").select("id").eq("tenant_id", t.tenantId)).data).toHaveLength(0);

      // The provider payload does not carry a disposition; sorting sets it. Linking again opens the job.
      await db.from("calls").update({ disposition: "callback_requested" }).eq("id", call!.id);
      const link = await db.rpc("link_call_contact", { p_tenant_id: t.tenantId, p_call_id: call!.id });
      expect(link.data).toBe(call!.contact_id);
      const { data: jobs } = await db.from("leads").select("id, stage, source_call_id, contact_id").eq("tenant_id", t.tenantId);
      expect(jobs).toEqual([{ id: expect.any(String), stage: "new", source_call_id: call!.id, contact_id: call!.contact_id }]);

      const before = await snapshot(t.tenantId);
      expect(await deliver(payload)).toEqual({ status: 200, body: { received: true, duplicate: true } });
      await drain();
      await db.rpc("link_call_contact", { p_tenant_id: t.tenantId, p_call_id: call!.id });
      expect(await snapshot(t.tenantId)).toEqual(before);

      // A second call from the same number lands on the same contact.
      const conv2 = conversationId();
      await deliver(endedPayload({ conversationId: conv2, agentId: t.providerAgentId, projectId: t.providerProjectId, from: "+15550170001" }));
      await drain();
      const { data: call2 } = await db.from("calls").select("contact_id").eq("provider_conversation_id", conv2).single();
      expect(call2!.contact_id).toBe(call!.contact_id);
      expect((await db.from("contacts").select("id").eq("tenant_id", t.tenantId)).data).toHaveLength(1);
    } finally {
      await deleteTenant(db, t.tenantId);
    }
  });

  it("parallel workers handling calls from one new number make one contact and fail nothing", async () => {
    const t = await createTenant(db, "cust-race");
    try {
      const convs = Array.from({ length: 6 }, () => conversationId());
      for (const conv of convs) {
        await deliver(endedPayload({ conversationId: conv, agentId: t.providerAgentId, projectId: t.providerProjectId, from: "+15550170050" }));
      }
      await Promise.all([processInboxBatch({ batch: 2 }, db), processInboxBatch({ batch: 2 }, db), processInboxBatch({ batch: 2 }, db)]);
      await drain();
      const { data: inbox } = await db.from("webhook_inbox").select("state, last_error").in("dedupe_key", convs.map((c) => `conversation.ended:${c}`));
      expect(inbox!.every((r) => r.state === "processed")).toBe(true);
      expect((await db.from("contacts").select("id").eq("tenant_id", t.tenantId)).data).toHaveLength(1);
      const { data: calls } = await db.from("calls").select("contact_id").eq("tenant_id", t.tenantId);
      expect(new Set(calls!.map((c) => c.contact_id)).size).toBe(1);
    } finally {
      await deleteTenant(db, t.tenantId);
    }
  });

  it("a member cannot run link_call_contact", async () => {
    const { data: call } = await db.from("calls").insert({ tenant_id: a.tenantId, agent_id: a.agentId, provider_conversation_id: `link-${randomUUID()}`, caller_e164: "+15550170009" }).select("id").single();
    const r = await rpc(owner.client, "link_call_contact", { p_tenant_id: a.tenantId, p_call_id: call!.id });
    expect(r.error?.code).toBe("42501");
  });
});

describe("merging while other work happens (parallel races)", () => {
  const ROUNDS = 20;
  let t: SyntheticTenant;
  let boss: Session;

  beforeAll(async () => {
    t = await createTenant(db, "cust-merge-race");
    boss = await createMemberSession(db, t.tenantId, "owner");
    userIds.push(boss.userId);
  });

  afterAll(async () => {
    await deleteTenant(db, t.tenantId);
  });

  const phone = (round: number, which: number) => `+1555019${String(round * 2 + which).padStart(4, "0")}`;
  async function contact(name: string, number: string): Promise<string> {
    const { data, error } = await db.from("contacts").insert({ tenant_id: t.tenantId, name, phone_e164: number }).select("id").single();
    if (error) throw error;
    return data.id as string;
  }

  it("a call from a number being merged always ends on a live customer, and no job belongs to a merged one", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await contact(`Race A ${round}`, phone(round, 0));
      const b = await contact(`Race B ${round}`, phone(round, 1));
      const callIds: string[] = [];
      for (let k = 0; k < 3; k += 1) {
        const { data, error } = await db
          .from("calls")
          .insert({ tenant_id: t.tenantId, provider_conversation_id: `race-${randomUUID()}`, caller_e164: phone(round, 0), disposition: "callback_requested", status: "completed", started_at: new Date().toISOString() })
          .select("id")
          .single();
        if (error) throw error;
        callIds.push(data.id as string);
      }
      const answers = await Promise.all([
        rpc(boss.client, "contact_merge", { p_tenant_id: t.tenantId, p_from_id: a, p_into_id: b }),
        ...callIds.map((id) => rpc(db, "link_call_contact", { p_tenant_id: t.tenantId, p_call_id: id })),
      ]);
      for (const answer of answers) expect(answer.error, `round ${round}`).toBeNull();
      expect(answers[0]!.data, `round ${round}`).toBe(true);

      const { data: calls } = await db.from("calls").select("id, contact_id").in("id", callIds);
      expect(calls!.every((c) => c.contact_id === b), `round ${round}: every call is on the live customer`).toBe(true);
      const { data: jobs } = await db.from("leads").select("contact_id").eq("tenant_id", t.tenantId).in("contact_id", [a, b]);
      expect(jobs!.every((j) => j.contact_id === b), `round ${round}: no job on the merged customer`).toBe(true);
    }
    const { count } = await db.from("contacts").select("id", { count: "exact", head: true }).eq("tenant_id", t.tenantId);
    expect(count).toBe(ROUNDS * 2);
  });

  it("job changes racing a merge never deadlock and leave the job on the live customer", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await contact(`Lock A ${round}`, phone(round + 40, 0));
      const b = await contact(`Lock B ${round}`, phone(round + 40, 1));
      const { data: job, error } = await db.from("leads").insert({ tenant_id: t.tenantId, contact_id: a, stage: "new" }).select("id").single();
      if (error) throw error;
      const [merge, stage] = await Promise.all([
        rpc(boss.client, "contact_merge", { p_tenant_id: t.tenantId, p_from_id: a, p_into_id: b }),
        rpc(boss.client, "lead_set_stage", { p_tenant_id: t.tenantId, p_lead_id: job.id, p_stage: "contacted" }),
      ]);
      expect(merge.error, `round ${round}: merge`).toBeNull();
      expect(merge.data).toBe(true);
      expect(stage.error, `round ${round}: stage change (a deadlock is 40P01)`).toBeNull();
      const { data: after } = await db.from("leads").select("contact_id, stage").eq("id", job.id).single();
      expect(after!.contact_id, `round ${round}: job is on the live customer`).toBe(b);
      if (stage.data === true) expect(after!.stage).toBe("contacted");
      else expect(stage.data).toBe(false);
    }
  });
});
