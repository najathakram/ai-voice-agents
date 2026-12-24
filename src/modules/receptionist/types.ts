/**
 * S3 receptionist contract (Commit 0). Decision: factory/briefs/2026-12-11-s3/decision.md.
 * Builders import this file; they never edit it. A change here is a lead change.
 *
 * Knowledge content is English only. Spanish lives in `knowledge_translations`, keyed by a fixed
 * path and the sha256 of the English text at that path, and is served only after a person's review.
 */
import { z } from "zod";
import { wordingProblems } from "./notice";

export const LANGS = ["en", "es"] as const;
export type Lang = (typeof LANGS)[number];

const itemId = z.string().regex(/^[a-z0-9-]{1,40}$/);
const text = (max: number) => z.string().trim().min(1).max(max);

function uniqueIds(items: readonly { id: string }[]): boolean {
  return new Set(items.map((i) => i.id)).size === items.length;
}

export const ServiceSchema = z.object({
  id: itemId,
  name: text(80),
  description: z.string().trim().max(400),
  offered: z.boolean(),
});

export const FaqSchema = z.object({ id: itemId, question: text(200), answer: text(600) });
export const PolicySchema = z.object({ id: itemId, topic: text(80), text: text(600) });

/** The stored facts, readable whatever the greeting and notice say: the knowledge tool, and the screen where they are fixed. */
export const KnowledgeFactsSchema = z.object({
  companyName: text(120),
  greeting: text(300),
  /** Q88: null = no text of their own, so the default notice is spoken (fixed-lines). There is no way to switch it off. */
  recordingNotice: z.string().trim().min(1).max(300)
    .nullable(),
  about: z.string().trim().max(600),
  services: z.array(ServiceSchema).max(60).refine(uniqueIds, "Two services share an id"),
  serviceArea: z.object({
    summary: z.string().trim().max(400),
    zips: z.array(z.string().regex(/^\d{5}$/)).max(200),
  }),
  faqs: z.array(FaqSchema).max(100).refine(uniqueIds, "Two questions share an id"),
  policies: z.array(PolicySchema).max(40).refine(uniqueIds, "Two policies share an id"),
  emergency: z.object({
    /** Extra owner text. The fixed gas and carbon monoxide lines are always added and cannot be removed. */
    script: z.string().trim().max(600),
    escalateTo: z.enum(["callback", "transfer"]),
  }),
  neverSay: z.array(text(120)).max(30),
});

/** What may be saved and sent to callers (Q131: also the words that speak of recording). */
export const KnowledgeContentSchema = KnowledgeFactsSchema.superRefine((c, ctx) => {
  for (const p of wordingProblems(c)) ctx.addIssue({ code: "custom", path: [p.field], message: p.message });
});
export type KnowledgeContent = z.infer<typeof KnowledgeContentSchema>;

/**
 * Translatable paths. Grammar is fixed; `<id>` is the item id:
 * about | serviceArea.summary | services[<id>].name | services[<id>].description |
 * faqs[<id>].question | faqs[<id>].answer | policies[<id>].text | emergency.script
 */
export type KnowledgePath = string;

/** Every translatable path with its English text; empty strings are skipped. Order is stable. */
export function pathsOf(content: KnowledgeContent): { path: KnowledgePath; en: string }[] {
  const out: { path: KnowledgePath; en: string }[] = [];
  const add = (path: string, en: string) => {
    if (en.trim().length > 0) out.push({ path, en });
  };
  add("about", content.about);
  add("serviceArea.summary", content.serviceArea.summary);
  for (const s of content.services) {
    add(`services[${s.id}].name`, s.name);
    add(`services[${s.id}].description`, s.description);
  }
  for (const f of content.faqs) {
    add(`faqs[${f.id}].question`, f.question);
    add(`faqs[${f.id}].answer`, f.answer);
  }
  for (const p of content.policies) add(`policies[${p.id}].text`, p.text);
  add("emergency.script", content.emergency.script);
  return out;
}

/** The core set that must have current reviewed Spanish before compile may switch Spanish on. */
export function corePathsOf(content: KnowledgeContent): KnowledgePath[] {
  const core: KnowledgePath[] = [];
  if (content.about.trim()) core.push("about");
  if (content.serviceArea.summary.trim()) core.push("serviceArea.summary");
  for (const s of content.services) if (s.offered) core.push(`services[${s.id}].name`);
  return core;
}

/** One reviewed translation row as read from `knowledge_translations`. */
export interface TranslationRow {
  path: KnowledgePath;
  enSha256: string; // lowercase hex of sha256(UTF-8 English text)
  esText: string;
  reviewedBy: string;
  reviewedAt: string; // ISO timestamp
}

// ---------- Prices ----------

export const PRICE_UNITS = ["job", "visit", "hour", "sq_ft", "linear_ft"] as const;
export type PriceUnit = (typeof PRICE_UNITS)[number];

export const PRICE_RULE_STATUSES = ["draft", "approved", "retired"] as const;
export type PriceRuleStatus = (typeof PRICE_RULE_STATUSES)[number];

export interface PriceRule {
  id: string;
  serviceKey: string;
  label: string;
  labelEs: string | null;
  unit: PriceUnit;
  minCents: number; // integer
  maxCents: number; // integer, >= minCents
  minQuantity: number | null;
  maxQuantity: number | null;
  assumptions: string | null; // max 400
  assumptionsEs: string | null; // max 400
  validFrom: string; // YYYY-MM-DD, tenant local date, inclusive
  validTo: string | null; // YYYY-MM-DD, tenant local date, inclusive
  status: PriceRuleStatus;
}

// ---------- Tools ----------

export const TOOL_NAMES = ["knowledge", "pricing", "lead", "callback", "emergency", "check_availability", "book_visit", "decline_recording", "text_consent"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const TOOL_STATUSES = ["ok", "unavailable", "needs_info", "pending", "error"] as const;
export type ToolStatus = (typeof TOOL_STATUSES)[number];

export const TOOL_REASONS = [
  "no_match",
  "no_translation",
  "lang_missing",
  "bad_lang",
  "no_rule",
  "unapproved",
  "out_of_date",
  "out_of_bounds",
  "discount_request",
  "needs_info",
  // Q45 voice booking (docs/adr/ADR-q45-voice-booking.md)
  "which_visit",
  "need_name",
  "need_number",
  "no_slots",
  "calendar_unavailable",
  "not_offered",
  "confirm_first",
  "slot_taken",
  "already_booked",
] as const;
export type ToolReason = (typeof TOOL_REASONS)[number];

export const KNOWLEDGE_TOPICS = ["services", "area", "hours", "policies", "faq", "about"] as const;
export type KnowledgeTopic = (typeof KNOWLEDGE_TOPICS)[number];

export const EMERGENCY_KINDS = ["gas", "carbon_monoxide", "other"] as const;
export type EmergencyKind = (typeof EMERGENCY_KINDS)[number];

/** S4 seam reasons (S4 decision.md). Wired in wave 2 (L2). */
export const URGENT_REASON_BY_KIND: Record<EmergencyKind, "gas_smell" | "carbon_monoxide" | "caller_emergency"> = {
  gas: "gas_smell",
  carbon_monoxide: "carbon_monoxide",
  other: "caller_emergency",
};

/** Every answer is HTTP 200 with this body. `say` is one short sentence; never an id, error or secret. */
export interface ToolEnvelope<D = unknown> {
  status: ToolStatus;
  say: string;
  data: D | null;
}

/** `call_info` that Phonic nests in a POST tool body (contracts 1.6). */
export const CallInfoSchema = z.object({
  conversation_id: z.string().min(1).max(200),
  from_phone_number: z.string().max(40).nullish(),
  to_phone_number: z.string().max(40).nullish(),
});

// ---------- Database contract (names only; Brief A builds them) ----------

/** Member functions (SECURITY DEFINER, role checked inside, audited). */
export const RPC = {
  knowledgeDraftSave: "knowledge_draft_save", // (p_tenant_id uuid, p_content jsonb) -> knowledge_versions.id
  knowledgeDraftDiscard: "knowledge_draft_discard", // (p_tenant_id uuid)
  knowledgePublish: "knowledge_publish", // (p_tenant_id uuid, p_expected_revision int, p_expected_draft_id uuid) owner only -> version int
  knowledgeRestore: "knowledge_restore", // (p_tenant_id uuid, p_version int) -> new draft id
  knowledgeTranslationReview: "knowledge_translation_review", // (p_tenant_id uuid, p_path text, p_en_sha256 text, p_es_text text) owner or manager
  pricingRuleSave: "pricing_rule_save", // (p_tenant_id uuid, p_rule jsonb) -> id (always a draft)
  pricingRuleApprove: "pricing_rule_approve", // (p_tenant_id uuid, p_rule_id uuid, p_expected_updated_at timestamptz) owner only
  pricingRuleRetire: "pricing_rule_retire", // (p_tenant_id uuid, p_rule_id uuid)
  transferDestinationSave: "transfer_destination_save", // (p_tenant_id uuid, p_label text, p_phone_e164 text) -> id
  transferDestinationSetActive: "transfer_destination_set_active", // (p_tenant_id uuid, p_id uuid, p_active boolean)
  agentReleaseApprove: "agent_release_approve", // (p_tenant_id uuid, p_release_id uuid) owner or platform admin
} as const;

/** Service-role-only functions (revoked from anon and authenticated). */
export const SERVICE_RPC = {
  recordingRefuse: "recording_refuse_service", // (p_tenant_id, p_conversation_id, p_source: tool | words) Q88
  toolCredentialLookup: "tool_credential_lookup_service", // (p_agent_id uuid) -> table(tenant_id uuid, secret_hash text, revoked boolean), newest first
  toolCredentialRotate: "tool_credential_rotate_service", // (p_tenant_id uuid, p_agent_id uuid, p_secret_hash text, p_actor uuid) revokes older rows in the same tx
  toolCallBegin: "tool_call_begin_service", // (p_tenant_id, p_conversation_id, p_tool, p_request_key, p_lang, p_topic) -> table(id uuid, existing_result jsonb, is_new boolean)
  toolCallFinish: "tool_call_finish_service", // (p_tenant_id, p_id uuid, p_status text, p_reason text, p_result jsonb, p_duration_ms int)
  conversationLang: "tool_conversation_lang_service", // (p_tenant_id, p_conversation_id) -> 'es' | null (sticky Spanish)
  leadUpsertForConversation: "lead_upsert_for_conversation_service", // (p_tenant_id, p_conversation_id, p_caller_e164 text, p_fields jsonb) -> lead id; never nulls a value
  callbackRequest: "callback_request_service", // (p_tenant_id, p_conversation_id, p_reason text, p_best_time text, p_callback_e164 text)
  urgentIntent: "urgent_intent_service", // (p_tenant_id, p_conversation_id, p_reason text) -> boolean (true when new)
  urgentIntentCheck: "urgent_intent_check_service", // same arguments; the post-call check: writes only when the call has no urgent intent
  notifyUrgentCall: "notify_urgent_call_service", // (p_tenant_id, p_provider_conversation_id, p_call_id uuid|null, p_reason, p_callback_e164) -> jsonb; one alert per conversation and reason (Q50)
  agentReleaseCreate: "agent_release_create_service", // (p_tenant_id, p_agent_id, p_knowledge_version_id, p_config jsonb, p_fixed_lines_sha256 text, p_fixed_lines jsonb, p_spanish_coverage jsonb, p_additional_languages text[]) -> id
  linkConversationArtifacts: "link_conversation_artifacts_service", // (p_tenant_id, p_call_id) sets language, urgency, disposition, attaches intents and leads
  agentReleasePublishBegin: "agent_release_publish_begin_service", // (p_tenant_id, p_release_id, p_lease uuid, p_actor uuid) sets agents.publishing_release_id before the first Phonic write (P50)
  agentReleaseMarkPublished: "agent_release_mark_published_service", // (p_tenant_id, p_release_id, p_lease uuid, p_actor uuid) -> new published_version; one transaction, clears the marker, needs the live per-agent lease (P50)
  agentReleasePublishFailed: "agent_release_publish_failed_service", // (p_tenant_id, p_release_id, p_reason text, p_actor uuid) audit row only; the marker stays (P50)
  toolKnowledge: "tool_knowledge_service", // (p_tenant_id, p_agent_id) -> table(version, content, published_at): the knowledge of the agent's published release, else the published knowledge row (P50)
  agentConnect: "agent_connect_service", // (p_tenant_id, p_agent_id, p_provider_project, p_provider_project_name, p_provider_agent_id, p_number, p_secret_hash|null, p_actor, p_lease uuid) -> jsonb; one transaction, needs the live 'agent-connect:<tenant>' lease (P51)
  agentConnectRevoke: "agent_connect_revoke_service", // (p_tenant_id, p_agent_id, p_lease uuid, p_actor) revokes the live tool credentials before the new secret is written to Phonic (P51)
  tenantMaySpend: "tenant_may_spend_service", // (p_tenant uuid) -> boolean; false for a self-created business that has not paid (self-signup)
  jobLeaseAcquire: "job_lease_acquire_service", // (p_name text, p_seconds int) -> token uuid or null
  jobLeaseRelease: "job_lease_release_service", // (p_name text, p_token uuid)
  callTransferChecks: "call_transfer_checks_service", // (p_tenant_id, p_call_id) transfer follow-up and loop audit (S3-L7)
  appointmentHoldVoice: "appointment_hold_voice_service", // (p_tenant_id, p_conversation_id, p_staff_id, p_appointment_type_id, p_starts_at, p_lead_id, p_site_address, p_notes, p_idempotency_key) -> jsonb (Q45)
  appointmentConfirmVoice: "appointment_confirm_voice_service", // (p_tenant_id, p_conversation_id, p_id) -> jsonb; only a visit this conversation made (Q45)
  appointmentLinkConversation: "appointment_link_conversation_service", // (p_tenant_id, p_call_id) -> boolean; ties the conversation's visits to the call row (Q45)
  textConsentRecord: "text_consent_record_service", // (p_tenant_id, p_provider_conversation_id, p_phone_e164, p_granted, p_language, p_script_version) -> jsonb {id, created} | {error}; append only, a yes queues the confirmation (Q54)
  textPromiseAllowed: "caller_text_promise_allowed", // (p_tenant_id, p_phone_e164) -> boolean: the sender is ready and the number is not opted out (Q54)
} as const;

/** The 4.5 s overall budget for one tool call (contracts: endpoint_timeout_ms default 5000). */
export const TOOL_BUDGET_MS = 4_500;
