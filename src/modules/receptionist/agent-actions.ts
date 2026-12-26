"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { uniqueServiceKey } from "@/modules/pricing/service-key";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { sentTenantId } from "@/modules/tenancy/model";
import { type AgentResult, codeFromDbError, codeFromPublishReason, emptyContent, parsePriceForm, parseTransferForm, type PriceForm } from "./agent-screen";
import { loadTransfer } from "./agent-queries";
import { compileForTenant, publishDeps } from "./publish-server";
import { approveRelease, compileForAgent, createRelease, publishRelease } from "./releases";
import { createServiceClient } from "@/server/supabase-admin";
import { isDeepStrictEqual } from "node:util";
import { wordingProblems } from "./notice";
import { FaqSchema, type KnowledgeContent, KnowledgeContentSchema, KnowledgeFactsSchema, RPC } from "./types";


/** The signed-in member's own client and business (never one the caller names). Owner-only actions pass ["owner"]. */
async function member(roles: readonly ("owner" | "manager")[], pageTenantId: string | null) {
  try {
    const { active, userId } = await requireRole(roles, pageTenantId);
    return { userId, tenantId: active.tenantId, name: active.tenant.name, timezone: active.tenant.timezone, supabase: await createClient() };
  } catch (e) {
    if (e instanceof AuthorizationError) return e.reason === "stale_tenant" ? ("stale_tenant" as const) : ("forbidden" as const);
    return "failed" as const;
  }
}

/**
 * Reads the working copy, changes it, saves it as the draft (never live until an owner publishes). `baseId` is the row the
 * page showed (draft, else live): the revision alone is empty before and after an approval, and starts at 1 again in a new draft.
 * Checked here, not under the function's row lock: a save landing between this read and the write can still be overwritten.
 */
async function writeDraft(
  pageTenantId: string | null,
  revision: number | null,
  baseId: string | null,
  change: (content: KnowledgeContent) => KnowledgeContent | null,
): Promise<AgentResult> {
  if (revision !== null && !Number.isInteger(revision)) return { ok: false, code: "invalid" };
  const m = await member(["owner", "manager"], pageTenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const { data, error } = await m.supabase
      .from("knowledge_versions")
      .select("id, status, content, revision")
      .eq("tenant_id", m.tenantId)
      .in("status", ["draft", "published"]);
    if (error) return { ok: false, code: "failed" };
    const draft = data.find((r) => r.status === "draft");
    const row = draft ?? data.find((r) => r.status === "published");
    // Another row, or another revision of it, than the screen showed: someone else saved in between.
    if (((row?.id as string | undefined) ?? null) !== baseId || ((draft?.revision as number | undefined) ?? null) !== revision) return { ok: false, code: "stale" };
    const base = row?.content;
    const content = base ? KnowledgeFactsSchema.safeParse(base) : { success: true as const, data: emptyContent(m.name) };
    if (!content.success) return { ok: false, code: "failed" };
    const changed = change(content.data);
    if (!changed) return { ok: false, code: "not_found" };
    const next = KnowledgeContentSchema.safeParse(changed);
    if (!next.success) return { ok: false, code: wordingProblems(changed)[0]?.code ?? "invalid" };
    const r = await m.supabase.rpc("knowledge_draft_save", { p_tenant_id: m.tenantId, p_content: next.data, p_expected_revision: revision });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/** Adds a question (id from the screen) or replaces the one with that id. Owner or manager. */
export async function saveFaq(input: { tenantId: string; id: string; question: string; answer: string; revision: number | null; baseId: string | null }): Promise<AgentResult> {
  const faq = FaqSchema.safeParse({ id: input.id, question: input.question, answer: input.answer });
  if (!faq.success) return { ok: false, code: "invalid" };
  // Phonic fills "{{name}}" in a prompt as a template variable, so it is refused here, early (and again at publish).
  if (faq.data.question.includes("{{") || faq.data.answer.includes("{{")) return { ok: false, code: "braces" };
  return writeDraft(sentTenantId(input), input.revision, input.baseId, (c) => ({ ...c, faqs: c.faqs.some((f) => f.id === faq.data.id) ? c.faqs.map((f) => (f.id === faq.data.id ? faq.data : f)) : [...c.faqs, faq.data] }));
}

export async function removeFaq(input: { tenantId: string; id: string; revision: number | null; baseId: string | null }): Promise<AgentResult> {
  return writeDraft(sentTenantId(input), input.revision, input.baseId, (c) => (c.faqs.some((f) => f.id === input.id) ? { ...c, faqs: c.faqs.filter((f) => f.id !== input.id) } : null));
}

/** Q131 Q150: a new greeting or notice, saved as a draft. No notice keeps the stored one; an empty one means the standard one. Owner or manager. */
export async function saveWording(input: { tenantId: string; greeting: string; recordingNotice?: string; revision: number | null; baseId: string | null }): Promise<AgentResult> {
  if (typeof input?.greeting !== "string" || (input.recordingNotice !== undefined && typeof input.recordingNotice !== "string")) return { ok: false, code: "invalid" };
  const greeting = input.greeting.trim();
  const recordingNotice = input.recordingNotice === undefined ? undefined : input.recordingNotice.trim() || null;
  if (greeting.includes("{{") || recordingNotice?.includes("{{")) return { ok: false, code: "braces" };
  return writeDraft(sentTenantId(input), input.revision, input.baseId, (c) => ({ ...c, greeting, recordingNotice: recordingNotice === undefined ? c.recordingNotice : recordingNotice }));
}

/** Makes the draft the live knowledge. Owner only (the database checks again). `revision` and `draftId` are the draft the screen showed: a draft saved again or replaced since is "changed". */
export async function publishKnowledge(tenantId: string, revision: number | null, draftId: string | null): Promise<AgentResult> {
  if ((revision !== null && !Number.isInteger(revision)) || (draftId !== null && !z.string().uuid().safeParse(draftId).success)) return { ok: false, code: "invalid" };
  const m = await member(["owner"], tenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    // Q131: the database stores any notice, so the draft being approved is checked here. A draft changed after this read is "changed" below.
    if (draftId !== null) {
      const draft = await m.supabase.from("knowledge_versions").select("content").eq("tenant_id", m.tenantId).eq("id", draftId).maybeSingle();
      if (draft.error) return { ok: false, code: "failed" };
      const [problem] = wordingProblems(draft.data?.content);
      if (problem) return { ok: false, code: problem.code };
    }
    const r = await m.supabase.rpc("knowledge_publish", { p_tenant_id: m.tenantId, p_expected_revision: revision, p_expected_draft_id: draftId });
    if (r.error) return { ok: false, code: r.error.code === "55006" ? "changed" : codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/** Saves a price rule as a DRAFT. Editing an approved rule starts a new draft; only an approved rule is ever quoted. */
const PriceFormInput = z.object({
  id: z.string().optional(),
  label: z.string(),
  unit: z.string(),
  minDollars: z.string(),
  maxDollars: z.string(),
  assumptions: z.string(),
  validFrom: z.string(),
});

export async function savePriceRule(tenantId: string, input: PriceForm): Promise<AgentResult> {
  const parsedForm = PriceFormInput.safeParse(input);
  if (!parsedForm.success) return { ok: false, code: "invalid" };
  const form = parsedForm.data;
  const p = parsePriceForm(form);
  if (!p.ok) return { ok: false, code: "invalid", field: p.field, message: p.message };
  const id = form.id && z.string().uuid().safeParse(form.id).success ? form.id : undefined;
  if (form.id && !id) return { ok: false, code: "invalid" };
  const m = await member(["owner", "manager"], tenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    // An edit keeps what this screen does not show (service key, Spanish text, quantity bounds, end date).
    let old: Record<string, unknown> | null = null;
    if (id) {
      const { data, error } = await m.supabase.from("pricing_rules").select("*").eq("id", id).eq("tenant_id", m.tenantId).maybeSingle();
      if (error) return { ok: false, code: "failed" };
      if (!data) return { ok: false, code: "not_found" };
      old = data;
    }
    let serviceKey = old?.service_key as string | undefined;
    if (!serviceKey) {
      // A new service gets its own key even when another service's label cuts to the same slug.
      const { data: used, error: usedError } = await m.supabase.from("pricing_rules").select("service_key, label").eq("tenant_id", m.tenantId).limit(1000);
      if (usedError) return { ok: false, code: "failed" };
      serviceKey = uniqueServiceKey(p.label, used ?? []);
    }
    const rule = {
      id,
      service_key: serviceKey,
      label: p.label,
      label_es: old?.label_es ?? null,
      unit: p.unit,
      min_cents: p.minCents,
      max_cents: p.maxCents,
      min_quantity: old?.min_quantity ?? null,
      max_quantity: old?.max_quantity ?? null,
      assumptions: p.assumptions,
      assumptions_es: old?.assumptions_es ?? null,
      valid_from: p.validFrom,
      valid_to: old?.valid_to ?? null,
    };
    const r = await m.supabase.rpc("pricing_rule_save", { p_tenant_id: m.tenantId, p_rule: rule });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/**
 * Withdraws an approved price or deletes a draft one (status retired). The screen and this action are owner only, like
 * approving; the database function also lets a manager retire (it only ever stops a quote, and it is audited).
 * `was` is what the screen showed: a draft that someone approved meanwhile is live, so it is not deleted as "never quoted".
 * The pricing tool reads the table live, so it takes effect on the next call.
 */
export async function retirePriceRule(tenantId: string, ruleId: string, was: "draft" | "approved"): Promise<AgentResult> {
  if (!z.string().uuid().safeParse(ruleId).success || (was !== "draft" && was !== "approved")) return { ok: false, code: "invalid" };
  const m = await member(["owner"], tenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const row = await m.supabase.from("pricing_rules").select("status").eq("id", ruleId).eq("tenant_id", m.tenantId).maybeSingle();
    if (row.error) return { ok: false, code: "failed" };
    if (!row.data) return { ok: false, code: "not_found" };
    if (was === "draft" && row.data.status === "approved") return { ok: false, code: "price_changed" };
    const r = await m.supabase.rpc(RPC.pricingRuleRetire, { p_tenant_id: m.tenantId, p_rule_id: ruleId });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/** Approves a draft price rule: from then on the receptionist may quote it. Owner only. `updatedAt` is the row as the screen showed it: a price changed since is "changed". */
export async function approvePriceRule(tenantId: string, ruleId: string, updatedAt: string): Promise<AgentResult> {
  if (!z.string().uuid().safeParse(ruleId).success || !z.string().datetime({ offset: true }).safeParse(updatedAt).success) return { ok: false, code: "invalid" };
  const m = await member(["owner"], tenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const r = await m.supabase.rpc("pricing_rule_approve", { p_tenant_id: m.tenantId, p_rule_id: ruleId, p_expected_updated_at: updatedAt });
    if (r.error) return { ok: false, code: r.error.code === "55006" ? "changed" : codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/**
 * Saves the one number calls may be transferred to. Owner only. Format, "not one of our numbers" and switching the
 * previous number off all happen inside transfer_destination_save, in one transaction. A page that loaded another number than
 * the saved one is refused as stale (the knowledge save's wording). shortcut: checked here, not under the row lock, so two saves in the same moment can both pass; move the check into transfer_destination_save if businesses get several owners.
 */
export async function saveTransfer(input: { tenantId: string; label: string; phone: string; expectedPhone: string | null }): Promise<AgentResult> {
  if (typeof input?.label !== "string" || typeof input.phone !== "string") return { ok: false, code: "invalid" };
  if (input.expectedPhone !== null && typeof input.expectedPhone !== "string") return { ok: false, code: "invalid" };
  const parsed = parseTransferForm(input);
  if (!parsed.ok) return { ok: false, code: "invalid", field: parsed.field, message: parsed.message };
  const m = await member(["owner"], input.tenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    // `expectedPhone` is the number this page loaded. If the saved number is another one now, this save would put the old one back.
    const current = await loadTransfer(m.tenantId);
    if (current === undefined) return { ok: false, code: "failed" };
    if ((current?.phone ?? null) !== input.expectedPhone) return { ok: false, code: "stale" };
    const r = await m.supabase.rpc("transfer_destination_save", { p_tenant_id: m.tenantId, p_label: parsed.label, p_phone_e164: parsed.phone });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/**
 * Switches the saved transfer number off. Owner only (the database checks again). `expectedPhone` is the number the page
 * shows: another saved one (or none) is refused as stale. A published release keeps dialing it until the next publish.
 */
export async function turnOffTransfer(input: { tenantId: string; expectedPhone: string }): Promise<AgentResult> {
  if (typeof input?.expectedPhone !== "string") return { ok: false, code: "invalid" };
  const m = await member(["owner"], input.tenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const current = await loadTransfer(m.tenantId);
    if (current === undefined) return { ok: false, code: "failed" };
    if (current?.phone !== input.expectedPhone) return { ok: false, code: "stale" };
    const r = await m.supabase.rpc(RPC.transferDestinationSetActive, { p_tenant_id: m.tenantId, p_id: current.id, p_active: false });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/**
 * Publish: a release from the business's PUBLISHED facts (and its active transfer number, when emergencies are set to transfer), approved by this owner, pushed to Phonic.
 * An approved release with the very same content from an earlier attempt is reused, so a retry after a crash pushes the same
 * bytes and does not pile up releases. Owner only.
 */
export async function publishReceptionist(tenantId: string): Promise<AgentResult> {
  const m = await member(["owner"], tenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const ctx = await compileForTenant(m.tenantId, { name: m.name, timezone: m.timezone });
    if (ctx.error) return { ok: false, code: ctx.error };
    const deps = await publishDeps();
    if (!deps) return { ok: false, code: "failed" };
    // Nothing is created for an agent that is not connected yet.
    if (!(await deps.hasToolCredential(m.tenantId, ctx.agentId))) return { ok: false, code: "not_connected" };
    const service = createServiceClient();
    const { compiled, agent, tools } = compileForAgent(ctx.compile, ctx.agentId);
    // Caught here, before a release is made, with a message that says where to look.
    if (agent.system_prompt.includes("{{") || agent.welcome_message.includes("{{")) return { ok: false, code: "braces" };
    const want = { agent, tools };
    const { data: pending, error } = await service
      .from("agent_releases")
      .select("id, config, fixed_lines_sha256")
      .eq("tenant_id", m.tenantId)
      .eq("agent_id", ctx.agentId)
      .eq("status", "approved")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return { ok: false, code: "failed" };
    let releaseId = pending && pending.fixed_lines_sha256 === compiled.fixedLinesSha256 && isDeepStrictEqual(pending.config, want) ? (pending.id as string) : null;
    if (!releaseId) {
      const created = await createRelease({ service }, { tenantId: m.tenantId, agentId: ctx.agentId, knowledgeVersionId: ctx.knowledgeVersionId, compile: ctx.compile });
      if (!created.ok) return { ok: false, code: "failed" };
      const approved = await approveRelease({ member: m.supabase }, m.tenantId, created.value.id);
      if (!approved.ok) return { ok: false, code: "forbidden" };
      releaseId = created.value.id;
    }
    const out = await publishRelease(deps, m.tenantId, releaseId, m.userId);
    if (!out.ok) return { ok: false, code: codeFromPublishReason(out.reason) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/**
 * Roll back, owner only. Normally the most recently replaced release goes out again from its stored config. The marker
 * decides otherwise: after an unfinished roll back the same marked release goes out again; after an unfinished publish the
 * release still published in our records goes out again (the older superseded one is not what callers last heard).
 */
export async function rollBackReceptionist(tenantId: string): Promise<AgentResult> {
  const m = await member(["owner"], tenantId);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const { data: agent, error: agentError } = await m.supabase
      .from("agents")
      .select("id, publishing_release_id")
      .eq("tenant_id", m.tenantId)
      .eq("provider", "phonic")
      .order("created_at")
      .limit(1)
      .maybeSingle();
    if (agentError) return { ok: false, code: "failed" };
    if (!agent) return { ok: false, code: "not_found" };
    const marked = (agent.publishing_release_id as string | null) ?? null;
    let markedStatus: string | undefined;
    if (marked) {
      // A failed read must not look like "not superseded": that would send the published release again and clear the marker.
      const read = await m.supabase.from("agent_releases").select("status").eq("tenant_id", m.tenantId).eq("agent_id", agent.id).eq("id", marked).maybeSingle();
      if (read.error) return { ok: false, code: "failed" };
      markedStatus = read.data?.status as string | undefined;
    }
    const resend = marked !== null && markedStatus !== "superseded";
    const { data, error } =
      marked !== null && !resend
        ? { data: { id: marked }, error: null }
        : await m.supabase
            .from("agent_releases")
            .select("id")
            .eq("tenant_id", m.tenantId)
            .eq("agent_id", agent.id)
            .eq("status", resend ? "published" : "superseded")
            .order("updated_at", { ascending: false })
            .limit(1)
            .maybeSingle();
    if (error) return { ok: false, code: "failed" };
    if (!data) return { ok: false, code: "not_found" };
    const deps = await publishDeps();
    if (!deps) return { ok: false, code: "failed" };
    const out = await publishRelease(deps, m.tenantId, data.id as string, m.userId, resend);
    if (!out.ok) {
      const code = codeFromPublishReason(out.reason);
      return { ok: false, code: code === "publish_failed" ? "rollback_failed" : code };
    }
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}
