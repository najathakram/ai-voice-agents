import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { Opening } from "./agent-screen";
import { openingOf } from "./compile";
import { wordingProblems, type WordingProblem } from "./notice";
import { KnowledgeFactsSchema, type KnowledgeContent } from "./types";

export interface StoredWording {
  greeting: string;
  recordingNotice: string;
  problems: WordingProblem[];
}

export interface KnowledgeView {
  /** The working copy: the draft if there is one, else what is live, else null. */
  content: KnowledgeContent | null;
  /** Q150: the stored words to edit, empty when there are no facts yet; `problems` names a refused one (Q131). Null when the facts cannot be read. */
  wording: StoredWording | null;
  /** Q143: null when there are no facts, or the stored words are refused (then `wording` shows them). */
  opening: Opening | null;
  /** The draft's revision, or null when there is no draft. Sent back on save (L-035). */
  revision: number | null;
  /** The draft's id, sent back with the revision on publish (a new draft after a discard restarts at revision 1). */
  draftId: string | null;
  /** The row `content` was read from (draft, else live), sent back on a save so one from an old page is refused. */
  baseId: string | null;
  hasDraft: boolean;
  isLive: boolean;
}

export interface PriceRow {
  id: string;
  serviceKey: string;
  label: string;
  unit: string;
  minCents: number;
  maxCents: number;
  assumptions: string | null;
  validFrom: string;
  validTo: string | null;
  status: "draft" | "approved";
  /** As the database holds it (microseconds kept): sent back with an approval, never shown. */
  updatedAt: string;
}

export interface TransferView {
  id: string;
  label: string;
  phone: string;
}

/** Reads through the signed-in member's client, so RLS decides. Null for a part that could not be read. */
export async function loadKnowledge(tenantId: string): Promise<KnowledgeView | null> {
  const { data, error } = await (await createClient())
    .from("knowledge_versions")
    .select("id, status, content, revision")
    .eq("tenant_id", tenantId)
    .in("status", ["draft", "published"]);
  if (error) return null;
  const draft = data.find((r) => r.status === "draft");
  const live = data.find((r) => r.status === "published");
  const parsed = KnowledgeFactsSchema.safeParse((draft ?? live)?.content);
  const content = parsed.success ? parsed.data : null;
  const problems = wordingProblems(content);
  const wording = content || !data.length ? { greeting: content?.greeting ?? "", recordingNotice: content?.recordingNotice ?? "", problems } : null;
  const approved = KnowledgeFactsSchema.safeParse(live?.content);
  let opening: Opening | null = null;
  if (content && !problems.length) {
    const text = openingOf(content);
    // A draft that leaves the words as approved is not "draft words".
    const changed = draft && (!approved.success || openingOf(approved.data) !== text);
    opening = { text, state: changed ? "draft" : "approved", greeting: content.greeting, ownNotice: content.recordingNotice !== null };
  }
  return { content, wording, opening, revision: draft ? (draft.revision as number) : null, draftId: draft ? (draft.id as string) : null, baseId: ((draft ?? live)?.id as string | undefined) ?? null, hasDraft: !!draft, isLive: !!live };
}

export async function loadPriceRules(tenantId: string): Promise<PriceRow[] | null> {
  const { data, error } = await (await createClient())
    .from("pricing_rules")
    .select("id, service_key, label, unit, min_cents, max_cents, assumptions, valid_from, valid_to, status, updated_at")
    .eq("tenant_id", tenantId)
    .in("status", ["draft", "approved"])
    .order("label");
  if (error) return null;
  return data.map((r) => ({
    id: r.id as string,
    serviceKey: r.service_key as string,
    label: r.label as string,
    unit: r.unit as string,
    minCents: Number(r.min_cents),
    maxCents: Number(r.max_cents),
    assumptions: (r.assumptions as string | null) ?? null,
    validFrom: r.valid_from as string,
    validTo: (r.valid_to as string | null) ?? null,
    status: r.status as "draft" | "approved",
    updatedAt: r.updated_at as string,
  }));
}

/** The one active transfer destination: null when none, `undefined` when it could not be read. */
export async function loadTransfer(tenantId: string): Promise<TransferView | null | undefined> {
  const { data, error } = await (await createClient())
    .from("transfer_destinations")
    .select("id, label, phone_e164")
    .eq("tenant_id", tenantId)
    .eq("active", true)
    .maybeSingle();
  if (error) return undefined;
  return data ? { id: data.id as string, label: data.label as string, phone: data.phone_e164 as string } : null;
}
