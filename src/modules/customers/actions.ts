"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formatPhone, normalizePhone } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/server/supabase-admin";
import { AuthorizationError, requireRole, requireRoleNoPageCheck } from "@/modules/tenancy/context";
import { type MemberRole, sentTenantId } from "@/modules/tenancy/model";
import { tenantToday } from "./present";
import { listCustomers } from "./queries";
import { type ActionResult, resultFromRpc } from "./result";
import { STAGES } from "./types";

const ANY: readonly MemberRole[] = ["owner", "manager", "staff"];
const LEAD_ROLES: readonly MemberRole[] = ["owner", "manager"];

const id = z.uuid();
const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => (v == null || v.trim() === "" ? null : v.trim()));
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)));

const Phone = z
  .string()
  .nullish()
  .transform((v, ctx) => {
    if (v == null || v.trim() === "") return null;
    const e164 = normalizePhone(v);
    if (!e164) ctx.addIssue({ code: "custom", message: "invalid_phone" });
    return e164;
  });

/** The version a form loaded. Absent for an Undo (last change wins). */
const version = z.number().int().min(1).max(2_000_000_000).nullish().transform((v) => v ?? null);

const ContactInput = z.object({
  contactId: id.nullish(),
  name: optionalText(120),
  phone: Phone,
  email: optionalText(254),
  address: optionalText(300),
  expectedVersion: version,
});
const JobInput = z.object({ contactId: id, scope: optionalText(2000) });
const StageInput = z.object({ leadId: id, stage: z.enum(STAGES) });
const NextStepInput = z.object({ leadId: id, text: optionalText(200), due: isoDate.nullish().transform((v) => v ?? null), expectedVersion: version });
const LeadOnly = z.object({ leadId: id });
/** Done names the step the person saw (text exactly as shown, and its due date); the database refuses if either changed. */
const CompleteInput = z.object({ leadId: id, expectedText: z.string().min(1).max(200), expectedDue: isoDate.nullish().transform((v) => v ?? null) });
const AssignInput = z.object({ leadId: id, userId: id.nullish().transform((v) => v ?? null) });
const DetailsInput = z.object({
  leadId: id,
  scope: optionalText(2000),
  siteAddress: optionalText(300),
  timeline: optionalText(200),
  budgetNote: optionalText(200),
  expectedVersion: version,
});
const NoteAddInput = z.object({ contactId: id, leadId: id.nullish().transform((v) => v ?? null), body: z.string().trim().min(1).max(2000) });
const NoteEditInput = z.object({ eventId: id, body: z.string().trim().min(1).max(2000) });
const EventOnly = z.object({ eventId: id });
const MergeInput = z.object({ fromId: id, intoId: id });
const ContactOnly = z.object({ contactId: id });

/**
 * One shape for every action: Zod first, then the role check, then the audited RPC.
 * The active tenant comes from the verified session, never from the caller.
 */
async function run<S extends z.ZodType, T extends object>(
  schema: S,
  raw: unknown,
  roles: readonly MemberRole[],
  call: (
    rpc: Awaited<ReturnType<typeof createClient>>["rpc"],
    tenantId: string,
    input: z.output<S>,
  ) => PromiseLike<{ data: unknown; error: { code?: string | null; message?: string | null } | null }>,
  onOk: (data: unknown) => T,
  /**
   * The database answers "no" the same way for an unknown id, another business's id and "not yours". When it says
   * no, this may tell the last one apart using only rows the caller can already read; true means "not allowed".
   */
  notAllowed?: (supabase: Awaited<ReturnType<typeof createClient>>, who: { userId: string; role: MemberRole }, input: z.output<S>) => Promise<boolean>,
): Promise<ActionResult<T>> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "invalid" };

  let tenantId: string;
  let who: { userId: string; role: MemberRole };
  try {
    const ctx = await requireRole(roles, sentTenantId(raw));
    tenantId = ctx.active.tenantId;
    who = { userId: ctx.userId, role: ctx.active.role };
  } catch (e) {
    if (e instanceof AuthorizationError) return { ok: false, code: e.reason === "stale_tenant" ? "stale_tenant" : "forbidden" };
    return { ok: false, code: "failed" };
  }

  try {
    const supabase = await createClient();
    const answer = await call(supabase.rpc.bind(supabase), tenantId, parsed.data);
    const result = resultFromRpc(answer, onOk);
    // A refused save also refreshes the page, so the person sees what is saved now.
    if (result.ok || result.code === "conflict") revalidatePath("/customers");
    else if (result.code === "phone_in_use" && result.keptId) {
      // Name the customer who holds the number (a row the caller can already read).
      const { data } = await supabase.from("contacts").select("name, phone_e164").eq("id", result.keptId).maybeSingle();
      const kept = data ? (data.name ?? formatPhone(data.phone_e164)) : null;
      // The id goes too: Add customer links to the customer who holds the number (a row any member can already open).
      return kept ? { ok: false, code: "phone_in_use", kept, keptId: result.keptId } : { ok: false, code: "phone_in_use" };
    }
    else if (result.code === "not_found" && notAllowed && (await notAllowed(supabase, who, parsed.data))) return { ok: false, code: "forbidden" };
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}

const done = () => ({});
/** A save answers with the version the row is at after it (a form holds that from then on). */
const versionOf = (data: unknown) => ({ version: Number(data) });

export async function saveContact(input: {
  tenantId: string;
  contactId?: string | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  expectedVersion?: number | null;
}): Promise<ActionResult<{ contactId: string; version: number }>> {
  return run(
    ContactInput,
    input,
    ANY,
    (rpc, tenantId, v) =>
      rpc("contact_save_versioned", {
        p_tenant_id: tenantId,
        p_contact_id: v.contactId ?? null,
        p_name: v.name,
        p_phone_e164: v.phone,
        p_email: v.email,
        p_address: v.address,
        p_expected_version: v.expectedVersion,
      }),
    (data) => {
      const d = data as { id: string; version: number };
      return { contactId: String(d.id), version: Number(d.version) };
    },
  );
}

export async function createJob(input: { tenantId: string; contactId: string; scope?: string | null }): Promise<ActionResult<{ leadId: string }>> {
  return run(
    JobInput,
    input,
    ANY,
    (rpc, tenantId, v) => rpc("lead_create", { p_tenant_id: tenantId, p_contact_id: v.contactId, p_scope: v.scope }),
    (data) => ({ leadId: String(data) }),
  );
}

/** The Undo of "New job": the database removes the job only while it is exactly as created, else not_found. */
export async function undoCreateJob(input: { tenantId: string; leadId: string }): Promise<ActionResult> {
  return run(LeadOnly, input, ANY, (rpc, tenantId, v) => rpc("lead_undo_create", { p_tenant_id: tenantId, p_lead_id: v.leadId }), done);
}

export async function setStage(input: { tenantId: string; leadId: string; stage: string }): Promise<ActionResult> {
  return run(StageInput, input, ANY, (rpc, tenantId, v) => rpc("lead_set_stage", { p_tenant_id: tenantId, p_lead_id: v.leadId, p_stage: v.stage }), done);
}

export async function setNextStep(input: { tenantId: string; leadId: string; text: string | null; due: string | null; expectedVersion?: number | null }): Promise<ActionResult<{ version: number }>> {
  return run(
    NextStepInput,
    input,
    ANY,
    (rpc, tenantId, v) => rpc("lead_set_next_step", { p_tenant_id: tenantId, p_lead_id: v.leadId, p_text: v.text, p_due: v.due, p_expected_version: v.expectedVersion }),
    versionOf,
  );
}

/**
 * Returns the completed step so the screen can offer Undo by setting it again. Done clears only the step the person
 * saw: `expectedText` and `expectedDue` are what the screen showed, and a colleague's newer step answers `conflict`.
 */
export async function completeNextStep(input: {
  tenantId: string;
  leadId: string;
  expectedText: string;
  expectedDue: string | null;
}): Promise<ActionResult<{ text: string | null; due: string | null; version: number }>> {
  return run(
    CompleteInput,
    input,
    ANY,
    (rpc, tenantId, v) =>
      rpc("lead_complete_next_step", { p_tenant_id: tenantId, p_lead_id: v.leadId, p_expected_text: v.expectedText, p_expected_due: v.expectedDue }),
    (data) => {
      const d = data as { text?: string | null; due?: string | null; version?: number };
      return { text: d.text ?? null, due: d.due ?? null, version: Number(d.version) };
    },
  );
}

export async function assignLead(input: { tenantId: string; leadId: string; userId: string | null }): Promise<ActionResult> {
  return run(AssignInput, input, ANY, (rpc, tenantId, v) => rpc("lead_assign", { p_tenant_id: tenantId, p_lead_id: v.leadId, p_user_id: v.userId }), done);
}

export async function saveJobDetails(input: {
  tenantId: string;
  leadId: string;
  scope?: string | null;
  siteAddress?: string | null;
  timeline?: string | null;
  budgetNote?: string | null;
  expectedVersion?: number | null;
}): Promise<ActionResult<{ version: number }>> {
  return run(
    DetailsInput,
    input,
    ANY,
    (rpc, tenantId, v) =>
      rpc("lead_save_details", {
        p_tenant_id: tenantId,
        p_lead_id: v.leadId,
        p_scope: v.scope,
        p_site_address: v.siteAddress,
        p_timeline: v.timeline,
        p_budget_note: v.budgetNote,
        p_expected_version: v.expectedVersion,
      }),
    versionOf,
  );
}

export async function addNote(input: { tenantId: string; contactId: string; leadId?: string | null; body: string }): Promise<ActionResult<{ eventId: string }>> {
  return run(
    NoteAddInput,
    input,
    ANY,
    (rpc, tenantId, v) => rpc("contact_note_add", { p_tenant_id: tenantId, p_contact_id: v.contactId, p_lead_id: v.leadId, p_body: v.body }),
    (data) => ({ eventId: String(data) }),
  );
}

/** True when the note is visible to the caller (so it is in their business) and belongs to someone else, and the caller is staff. */
async function othersNoteAsStaff(
  supabase: Awaited<ReturnType<typeof createClient>>,
  who: { userId: string; role: MemberRole },
  input: { eventId: string },
): Promise<boolean> {
  if (who.role !== "staff") return false;
  const { data } = await supabase.from("contact_events").select("actor_user_id, kind").eq("id", input.eventId).maybeSingle();
  return data?.kind === "note" && data.actor_user_id !== who.userId;
}

export async function editNote(input: { tenantId: string; eventId: string; body: string }): Promise<ActionResult> {
  return run(NoteEditInput, input, ANY, (rpc, tenantId, v) => rpc("contact_note_edit", { p_tenant_id: tenantId, p_event_id: v.eventId, p_body: v.body }), done, othersNoteAsStaff);
}

export async function deleteNote(input: { tenantId: string; eventId: string }): Promise<ActionResult> {
  return run(EventOnly, input, ANY, (rpc, tenantId, v) => rpc("contact_note_delete", { p_tenant_id: tenantId, p_event_id: v.eventId }), done, othersNoteAsStaff);
}

export async function restoreNote(input: { tenantId: string; eventId: string }): Promise<ActionResult> {
  return run(EventOnly, input, ANY, (rpc, tenantId, v) => rpc("contact_note_restore", { p_tenant_id: tenantId, p_event_id: v.eventId }), done, othersNoteAsStaff);
}

/** Owner and manager only (checked here and again inside the database function). */
export async function mergeContacts(input: { tenantId: string; fromId: string; intoId: string }): Promise<ActionResult> {
  return run(MergeInput, input, LEAD_ROLES, (rpc, tenantId, v) => rpc("contact_merge", { p_tenant_id: tenantId, p_from_id: v.fromId, p_into_id: v.intoId }), done);
}

export async function unmergeContact(input: { tenantId: string; contactId: string }): Promise<ActionResult> {
  return run(ContactOnly, input, LEAD_ROLES, (rpc, tenantId, v) => rpc("contact_unmerge", { p_tenant_id: tenantId, p_from_id: v.contactId }), done);
}

export interface PickerItem {
  id: string;
  title: string;
  phone: string | null;
}

const FindInput = z.object({ q: z.string().max(60), excludeId: id.nullish() });

/**
 * Search for the merge picker: all customers whatever their stage, newest activity first, at most 8.
 * Read only; RLS scopes it to the signed-in member's tenant.
 */
export async function findCustomers(input: { q: string; excludeId?: string | null }): Promise<ActionResult<{ items: PickerItem[] }>> {
  const parsed = FindInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  let tenant: { tenantId: string; timeZone: string };
  try {
    const ctx = await requireRoleNoPageCheck(ANY);
    tenant = { tenantId: ctx.active.tenantId, timeZone: ctx.active.tenant.timezone };
  } catch (e) {
    return { ok: false, code: e instanceof AuthorizationError ? "forbidden" : "failed" };
  }
  try {
    const data = await listCustomers(await createClient(), tenant.tenantId, {
      filter: "all",
      q: parsed.data.q,
      today: tenantToday(tenant.timeZone),
      limit: 9,
    });
    const items = data.items
      .filter((c) => c.id !== parsed.data.excludeId)
      .slice(0, 8)
      .map((c) => ({ id: c.id, title: c.name ?? formatPhone(c.phoneE164), phone: c.name && c.phoneE164 ? formatPhone(c.phoneE164) : null }));
    return { ok: true, items };
  } catch {
    return { ok: false, code: "failed" };
  }
}

const OWNER_ONLY: readonly MemberRole[] = ["owner"];

export interface DeletedRecords {
  customers: number;
  calls: number;
  /** Calls that billing or a text opt-in record still points at: kept as empty entries. */
  callsKeptBlank: number;
  transcriptTurns: number;
  texts: number;
  jobs: number;
  visits: number;
  notes: number;
}

/**
 * Delete on request (UC20): owner only, checked here and again inside the audited function. The function removes the
 * rows and returns the recording keys; the files are removed from private storage afterwards, in one call. Visits already on Google
 * Calendar are not touched: `calendarEventsLeft` says how many the owner must remove there themselves.
 */
export async function deleteCustomerRecords(input: {
  tenantId: string;
  contactId: string;
}): Promise<ActionResult<{ deleted: DeletedRecords; calendarEventsLeft: number; recordingsNotRemoved: number }>> {
  const r = await run(
    ContactOnly,
    input,
    OWNER_ONLY,
    (rpc, tenantId, v) => rpc("contact_delete_records", { p_tenant_id: tenantId, p_contact_id: v.contactId }),
    // Never throws: the rows are already gone by now, so an odd answer must not read as "failed".
    (data) => ({ answer: (data ?? {}) as Record<string, unknown> }),
  );
  if (!r.ok) return r;
  const n = (k: string) => Number(r.answer[k]) || 0;
  const keys = Array.isArray(r.answer.recording_keys) ? r.answer.recording_keys.filter((k): k is string => typeof k === "string") : [];
  // The rows are gone: whatever goes wrong with the files is counted and told, never turned into a failure.
  let recordingsNotRemoved = 0;
  if (keys.length > 0) {
    try {
      const { error } = await createServiceClient().storage.from("recordings").remove(keys);
      if (error) recordingsNotRemoved = keys.length;
    } catch {
      recordingsNotRemoved = keys.length;
    }
  }
  return {
    ok: true,
    deleted: {
      customers: n("customers"),
      calls: n("calls"),
      callsKeptBlank: n("calls_kept_blank"),
      transcriptTurns: n("transcript_turns"),
      texts: n("texts"),
      jobs: n("jobs"),
      visits: n("visits"),
      notes: n("notes"),
    },
    calendarEventsLeft: n("calendar_events_left"),
    recordingsNotRemoved,
  };
}
