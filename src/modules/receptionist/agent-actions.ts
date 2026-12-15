"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { type AgentResult, codeFromDbError, emptyContent, isTransferNumber, parsePriceForm, type PriceForm } from "./agent-screen";
import { FaqSchema, KnowledgeContentSchema } from "./types";


/** The signed-in member's own client and business (never one the caller names). Owner-only actions pass ["owner"]. */
async function member(roles: readonly ("owner" | "manager")[]) {
  try {
    const { active } = await requireRole(roles);
    return { tenantId: active.tenantId, name: active.tenant.name, supabase: await createClient() };
  } catch (e) {
    return e instanceof AuthorizationError ? ("forbidden" as const) : ("failed" as const);
  }
}

/** Reads the working copy, changes the question list, saves it as the draft (never live until an owner publishes). */
async function writeFaqs(
  revision: number | null,
  change: (faqs: z.infer<typeof FaqSchema>[]) => z.infer<typeof FaqSchema>[] | null,
): Promise<AgentResult> {
  if (revision !== null && !Number.isInteger(revision)) return { ok: false, code: "invalid" };
  const m = await member(["owner", "manager"]);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const { data, error } = await m.supabase
      .from("knowledge_versions")
      .select("status, content, revision")
      .eq("tenant_id", m.tenantId)
      .in("status", ["draft", "published"]);
    if (error) return { ok: false, code: "failed" };
    const draft = data.find((r) => r.status === "draft");
    // The screen saw no draft but one exists now (or the other way round): someone else saved in between.
    if ((draft ? (draft.revision as number) : null) !== revision) return { ok: false, code: "stale" };
    const base = (draft ?? data.find((r) => r.status === "published"))?.content;
    const content = base ? KnowledgeContentSchema.safeParse(base) : { success: true as const, data: emptyContent(m.name) };
    if (!content.success) return { ok: false, code: "failed" };
    const faqs = change(content.data.faqs);
    if (!faqs) return { ok: false, code: "not_found" };
    const next = KnowledgeContentSchema.safeParse({ ...content.data, faqs });
    if (!next.success) return { ok: false, code: "invalid" };
    const r = await m.supabase.rpc("knowledge_draft_save", { p_tenant_id: m.tenantId, p_content: next.data, p_expected_revision: revision });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

/** Adds a question (id from the screen) or replaces the one with that id. Owner or manager. */
export async function saveFaq(input: { id: string; question: string; answer: string; revision: number | null }): Promise<AgentResult> {
  const faq = FaqSchema.safeParse({ id: input.id, question: input.question, answer: input.answer });
  if (!faq.success) return { ok: false, code: "invalid" };
  return writeFaqs(input.revision, (all) => (all.some((f) => f.id === faq.data.id) ? all.map((f) => (f.id === faq.data.id ? faq.data : f)) : [...all, faq.data]));
}

export async function removeFaq(input: { id: string; revision: number | null }): Promise<AgentResult> {
  return writeFaqs(input.revision, (all) => (all.some((f) => f.id === input.id) ? all.filter((f) => f.id !== input.id) : null));
}

/** Makes the draft the live knowledge. Owner only (the database checks again). */
export async function publishKnowledge(): Promise<AgentResult> {
  const m = await member(["owner"]);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const r = await m.supabase.rpc("knowledge_publish", { p_tenant_id: m.tenantId });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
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

export async function savePriceRule(input: PriceForm): Promise<AgentResult & { field?: string }> {
  const parsedForm = PriceFormInput.safeParse(input);
  if (!parsedForm.success) return { ok: false, code: "invalid" };
  const form = parsedForm.data;
  const p = parsePriceForm(form);
  if (!p.ok) return { ok: false, code: "invalid", field: p.field };
  const id = form.id && z.string().uuid().safeParse(form.id).success ? form.id : undefined;
  if (form.id && !id) return { ok: false, code: "invalid" };
  const m = await member(["owner", "manager"]);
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
    const serviceKey = (old?.service_key as string | undefined) ?? (p.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "service");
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

/** Approves a draft price rule: from then on the receptionist may quote it. Owner only. */
export async function approvePriceRule(ruleId: string): Promise<AgentResult> {
  if (!z.string().uuid().safeParse(ruleId).success) return { ok: false, code: "invalid" };
  const m = await member(["owner"]);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const r = await m.supabase.rpc("pricing_rule_approve", { p_tenant_id: m.tenantId, p_rule_id: ruleId });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}

const TransferInput = z.object({ label: z.string().trim().min(1).max(80), phone: z.string().trim().refine(isTransferNumber) });

/**
 * Saves the one number calls may be transferred to. Owner only. Format, "not one of our numbers" and switching the
 * previous number off all happen inside transfer_destination_save, in one transaction.
 */
export async function saveTransfer(input: { label: string; phone: string }): Promise<AgentResult> {
  const parsed = TransferInput.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const m = await member(["owner"]);
  if (typeof m === "string") return { ok: false, code: m };
  try {
    const r = await m.supabase.rpc("transfer_destination_save", { p_tenant_id: m.tenantId, p_label: parsed.data.label, p_phone_e164: parsed.data.phone });
    if (r.error) return { ok: false, code: codeFromDbError(r.error) };
    revalidatePath("/settings/receptionist");
    return { ok: true };
  } catch {
    return { ok: false, code: "failed" };
  }
}
