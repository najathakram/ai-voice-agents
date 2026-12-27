/**
 * Compile approved knowledge into a Phonic agent body and tool definitions (contracts 1.6, 1.8).
 * Pure and deterministic: same input, same bytes. No clock, no network, no price figures.
 * Spanish stays off unless the gate (review hash, core coverage, eval) passes.
 */
import type { Phonic } from "phonic";
import { CONSENT_REPLIES, consentQuestion } from "@/modules/texts/consent-script";
import { DAY_NAMES, FIXED_LINES, MONTH_NAMES, PROMPT_SAFETY, PROMPT_SWITCH, fixedLinesSnapshot, spanishLinesReviewed } from "./fixed-lines";
import { pickSpanish, sha256Hex } from "./i18n";
import { BOOKING_REVIEW, SKILLS, SKILL_BOOKING_V2 } from "./skills";
import { TRANSFER_TOOL_NAME, compileTransfer, type TransferCompiled, type TransferInput, type TransferToolConfig } from "./transfer";
import {
  EMERGENCY_KINDS,
  KNOWLEDGE_TOPICS,
  corePathsOf,
  pathsOf,
  type KnowledgeContent,
  type Lang,
  type ToolName,
  type TranslationRow,
} from "./types";

export interface CompileInput {
  tenant: { name: string; timezone: string };
  knowledge: KnowledgeContent;
  publishedAt: string | Date;
  translations: readonly TranslationRow[];
  tools: { baseUrl: string };
  spanishEvalPassed: boolean;
  /** The tenant's ONE active approved transfer destination. Omitted: no transfer tool is considered. It is used only when `knowledge.emergency.escalateTo` is "transfer". */
  transfer?: TransferInput;
  /** Today's approved price labels: boosted for speech recognition, never written into the prompt. */
  priceLabels?: readonly string[];
  /** Rewrites OUR fixed prompt lines (not the business's own words): the provider tool names of one agent (P51). */
  renameTools?: (fixedText: string) => string;
}

export interface ToolParameter {
  name: string;
  type: "string" | "number" | "boolean" | "enum";
  description: string;
  is_required: boolean;
  location: "request_body";
  enum_values?: string[];
}

export interface ToolDefinition {
  name: ToolName;
  description: string;
  type: "custom_webhook";
  execution_mode: "sync";
  endpoint_method: "POST";
  endpoint_url: string;
  endpoint_timeout_ms: number;
  require_speech_before_tool_call: boolean;
  uninterruptible: boolean;
  parameters: ToolParameter[];
}

export interface AgentBody {
  generate_welcome_message: false;
  welcome_message: string;
  system_prompt: string;
  timezone: string;
  default_language: "en";
  additional_languages: Lang[];
  multilingual_mode: "request";
  tools: (ToolName | typeof TRANSFER_TOOL_NAME)[];
  /** Words speech recognition should expect: the business, what it offers, what it has a price for. */
  boosted_keywords: string[];
}

export type CompiledTool = ToolDefinition | TransferToolConfig;

export interface SpanishCoverage {
  ready: number;
  total: number;
  missingCore: string[];
}

export interface CompileResult {
  agent: AgentBody;
  tools: CompiledTool[];
  fixedLinesSha256: string;
  fixedLines: ReturnType<typeof fixedLinesSnapshot>;
  spanishCoverage: SpanishCoverage;
  additionalLanguages: Lang[];
  /** Present only when `transfer` was given: what the destination compiled to. The tool is in `tools` only when emergencies are set to transfer too. */
  transfer?: TransferCompiled;
}

/**
 * Compile-time checks against the installed Phonic SDK (import type only, no runtime client):
 * our output must stay assignable to the SDK request types.
 */
type SdkAgentCheck = AgentBody extends Pick<Phonic.CreateAgentRequest, keyof AgentBody> ? true : never;
type SdkToolCheck = ToolDefinition extends Pick<Phonic.CreateToolRequest, keyof ToolDefinition> ? true : never;
export const SDK_CHECKS: [SdkAgentCheck, SdkToolCheck] = [true, true];

/** Parameter names Phonic reserves (contracts 1.6). Never used by our tools. */
export const RESERVED_PARAMETER_NAMES = [
  "call_info",
  "conversation_id",
  "from_phone_number",
  "pre_tool_speech",
  "pre_tool_text",
  "to_phone_number",
  "twilio_call_sid",
] as const;

const TOOL_TIMEOUT_MS = 5000;

const str = (name: string, description: string, required = false): ToolParameter => ({
  name,
  type: "string",
  description,
  is_required: required,
  location: "request_body",
});
const choice = (name: string, description: string, values: readonly string[], required = false): ToolParameter => ({
  name,
  type: "enum",
  description,
  is_required: required,
  location: "request_body",
  enum_values: [...values],
});
const flag = (name: string, description: string, required = false): ToolParameter => ({
  name,
  type: "boolean",
  description,
  is_required: required,
  location: "request_body",
});
// The lead and booking tools keep the caller id first, so another number said to them reaches nobody.
const OTHER_NUMBER = "If the caller wants to be called back on another number, use the callback tool with that number.";
const LANG = choice("lang", "The language the caller is speaking now: en or es.", ["en", "es"], true);

// Phonic makes the agent speak before every tool unless told not to: nothing may come before a safety or recording line, and a save needs no announcement.
const QUIET_TOOLS: readonly ToolName[] = ["emergency", "decline_recording", "lead", "text_consent"];
// Caller speech during a tool call cancels it, so only a look-up may be interrupted: every tool that does something runs to the end.
const LOOKUP_TOOLS: readonly ToolName[] = ["knowledge", "pricing", "check_availability"];

const toolDef =
  (base: string) =>
  (name: ToolName, description: string, parameters: ToolParameter[]): ToolDefinition => ({
    name,
    description,
    type: "custom_webhook",
    execution_mode: "sync",
    endpoint_method: "POST",
    endpoint_url: `${base}/api/tools/${name}`,
    endpoint_timeout_ms: TOOL_TIMEOUT_MS,
    require_speech_before_tool_call: !QUIET_TOOLS.includes(name),
    uninterruptible: !LOOKUP_TOOLS.includes(name),
    parameters: [...parameters, LANG],
  });

/** Q45 booking tools and the Q54 consent answer, exactly as docs/agent/tools.v1.draft.json (a unit test deep-equals them). Emitted only while `bookingApproved()`. */
export function bookingToolDefinitions(baseUrl: string): ToolDefinition[] {
  const def = toolDef(baseUrl.replace(/\/+$/, ""));
  return [
    def("check_availability", "Find open visit times. When you called only to read the today value, say nothing from the answer, unless it asks what kind of visit. Never offer a time this tool did not give you.", [
      str("visit_type", "The kind of visit, using a name this tool gave you. Leave empty if the caller has not said."),
      str("date_from", "The first day the caller can do, as YYYY-MM-DD. Leave empty for the soonest times."),
      str("time_from", "The earliest time of day the caller can do, as HH:MM in 24 hour time. Use 12:00 for the afternoon. Leave empty for any time."),
    ]),
    def("book_visit", "Book a time from check_availability, only after you read it back and the caller clearly said yes. Say the answer exactly. Only this answer can say a visit is booked.", [
      str("start", "The start of the chosen time, copied exactly from the check_availability answer.", true),
      str("caller_name", "The caller's name.", true),
      str("callback_number", `A number to reach the caller, as they said it. Leave empty to use the number they are calling from. ${OTHER_NUMBER}`),
      str("site_address", "Where the visit is, if it is at the caller's place."),
      str("notes", "What the visit is for, in a few words."),
      flag("caller_confirmed", "True only after you read back the day, time and name and the caller clearly said yes.", true),
    ]),
    def("text_consent", "Record the caller's answer to the text message question. When the book_visit answer ends with that question, say it, wait for the caller's reply, then call this. Never call it otherwise. Say the answer exactly.", [
      flag("agreed", "True only if the caller clearly said yes. False for no, silence or an unclear answer.", true),
    ]),
  ];
}

const BOOKING_LINE_KEYS = ["slots_offer", "slot_time", "slot_near", "or", "which_visit", "no_slots", "confirm_first", "need_name", "booked", "booking_pending", "slot_gone", "already_booked"] as const;

/**
 * The text the owner approves for booking (BOOKING_REVIEW.sha256 is its sha256): the v2 skill, the booking tool definitions
 * (without a host), the English booking lines with the day and month names they use, and the text message question with its
 * two answers. The Spanish drafts are covered by the Spanish review, not here.
 */
export function bookingCanonical(): string {
  return JSON.stringify({
    skill: SKILL_BOOKING_V2,
    tools: bookingToolDefinitions(""),
    lines: Object.fromEntries(BOOKING_LINE_KEYS.map((k) => [k, FIXED_LINES[k].en])),
    days: DAY_NAMES.en,
    months: MONTH_NAMES.en,
    consent: { question: consentQuestion("en", "{business}", "{last4}"), replies: CONSENT_REPLIES },
  });
}

/**
 * THE booking gate (L-051): the owner's named approval and a hash that matches the booking text as it is now. Compile and
 * the three booking tool routes check this; false means the old booking skill, no booking tools, and those routes answer `unavailable`.
 * `review` and `canonical` default to the live ones; pass others to check a snapshot.
 */
export function bookingApproved(
  review: { approvedBy: string | null; sha256: string | null } = BOOKING_REVIEW,
  canonical: string = bookingCanonical(),
): boolean {
  if (!review.approvedBy || !review.sha256) return false;
  return sha256Hex(canonical) === review.sha256;
}

function toolDefinitions(baseUrl: string, booking: boolean): ToolDefinition[] {
  const base = baseUrl.replace(/\/+$/, "");
  const def = toolDef(base);
  return [
    def("knowledge", "Look up an approved company fact.", [
      choice("topic", "What the caller asks about.", KNOWLEDGE_TOPICS, true),
      str("question", "The caller's question in a few words."),
    ]),
    def("pricing", "Get the approved price range for a service. Never state a price from any other source. Say the answer exactly, except in two cases. If it gives a list of services, do not say it yet: ask the caller which one they mean, then ask again with that name; if none fits, say the answer. If it needs the quantity, do not say it yet: ask how many or how big, then call again with the quantity; if the caller does not know, say the answer.", [
      str("service_key", "The service the caller asks about.", true),
      { name: "quantity", type: "number", description: "Size or amount the caller gave, if any.", is_required: false, location: "request_body" },
      choice("ask", "Set when the caller asks for a discount or a price match.", ["range", "discount", "price_match"]),
    ]),
    def("lead", `Save what the caller told you about their project. Call again when you learn more. Once it is saved, just carry on; do not announce it. ${OTHER_NUMBER}`, [
      str("caller_name", "The caller's name."),
      str("callback_number", `A number to call back, as the caller said it. ${OTHER_NUMBER}`),
      str("scope", "What the caller needs done."),
      str("site_address", "Where the work is."),
      str("timeline", "When the caller wants it done."),
      str("budget_said", "A budget the caller stated. Leave empty if none."),
    ]),
    def("callback", "Ask someone to call the caller back.", [
      str("reason", "Why the caller needs a call back.", true),
      str("caller_name", "The caller's name."),
      str("best_time", "The best time to call."),
      str("callback_number", "A number to call, as the caller said it."),
    ]),
    def("emergency", "Call at once for a gas smell, a carbon monoxide alarm, feeling sick from fumes, any other danger to someone, or something urgent happening now, like water coming through a ceiling (the last two are kind other). Say the answer exactly.", [
      choice("kind", "The kind of emergency.", EMERGENCY_KINDS, true),
    ]),
    def("decline_recording", "Call as soon as the caller says they do not want to be recorded or do not want the recording kept. Say the answer exactly, then carry on helping, unless someone is in danger: then the danger rule comes first.", []),
    ...(booking ? bookingToolDefinitions(base) : []),
  ];
}

/** Every tool definition we may ever push, booking included, for one host. Nothing in it is specific to a business (P50 test). */
export const allToolDefinitions = (baseUrl: string): ToolDefinition[] => toolDefinitions(baseUrl, true);

function spanishGate(
  knowledge: KnowledgeContent,
  translations: readonly TranslationRow[],
  publishedAt: string | Date,
  evalPassed: boolean,
): { additional: Lang[]; coverage: SpanishCoverage } {
  const enByPath = new Map(pathsOf(knowledge).map((p) => [p.path, p.en]));
  const core = corePathsOf(knowledge);
  const missingCore = core.filter((path) => {
    const en = enByPath.get(path);
    return en === undefined || pickSpanish(path, en, translations, publishedAt) === null;
  });
  const coverage: SpanishCoverage = { ready: core.length - missingCore.length, total: core.length, missingCore };
  const on = spanishLinesReviewed() && missingCore.length === 0 && evalPassed === true;
  return { additional: on ? ["es"] : [], coverage };
}

const HOW_YOU_TALK =
  "How you talk: warm, relaxed and brief, in everyday words and contractions. React in a few words to what they said, then ask one question. Vary okay, sure and got it, or skip them. If something went wrong, say you're sorry to hear it, without taking blame, arguing or promising a fix. Let people finish and think. Repeat back only a phone number, an address or a visit you're about to book. When they seem done, ask once if there's anything else, then a short goodbye. With gas, carbon monoxide or anyone in danger, skip all this: follow the safety rule at once, and say nothing before its line.";
const TOOL_ANSWERS =
  "Tool answers: say one exactly when told to. Put the others briefly in your own words, but keep every name, number, day, time and condition, and add no fact, time or promise.";
const ENGLISH_ONLY = "Answer in English. Pass lang en to every tool.";
const RECORDING_RULE =
  "If the caller says they do not want to be recorded, or do not want the recording kept, use decline_recording at once, say its answer exactly, and carry on helping them. Never say that recording has stopped or that the call is not recorded. If its answer is not ok, never say the recording will not be kept. If the first thing the caller says is no, or starts with no as an answer (not like no heat or no hot water), and it is not clear that the recording is fine with them, ask once: Is it okay if we keep the recording? If they say yes, carry on. If they say no, or do not clearly say yes, use decline_recording. If they mention danger instead, or refuse the recording and mention danger, the danger rule comes first: say the safety line, then use decline_recording, do not say its answer, and say only the safety line again. A no later in the call, to another question, is not about the recording.";
// Instructions to the model, not words it says, so English only: it answers in the caller's language.
const DANGER_STOP =
  "This rule comes before every other instruction here: recording, saving details, booking, callbacks and connecting. Gas, carbon monoxide, fire, flooding near power or a person in danger: after the safety line, stop. Do not ask for details, do not offer a callback and do not connect the caller, even if they ask for a person. If they keep talking or ask whether to wait, tell them not to wait and say the same line again. Go on only when they say they are safe and 911 has been called, or that it is not happening now.";
const DANGER_OTHER =
  "If someone is hurt or in danger, also tell the caller to hang up and call 911 now, and to get out first if it is not safe where they are. Never say that help is on its way. If you cannot tell whether anyone is in danger, ask once: Is anyone hurt or in danger right now?";
const URGENT_NO_DANGER =
  "If something urgent is happening and nobody is in danger, like water coming through a ceiling or no heat in freezing weather, call the emergency tool with kind other and say its answer.";
const URGENT_TRANSFER =
  `Then tell the caller you are connecting them to the team, then use ${TRANSFER_TOOL_NAME}. If nobody answers, use the callback tool so someone calls the caller back right away.`;
const URGENT_CALLBACK = "Then use the callback tool so someone calls the caller back right away.";
const TRANSFER_HANDOFF = `When a caller asks for a person and nobody is in danger, tell them you are connecting them to the team, then use ${TRANSFER_TOOL_NAME}. If nobody answers, offer a callback.`;
const CALLBACK_HANDOFF = "When a caller needs a person and nobody is in danger, offer a callback with the callback tool.";
const SPANISH_FACTS_RULE =
  "For a caller speaking Spanish, company facts, hours and prices come only from the tools; never translate the English facts yourself.";

function factsSummary(k: KnowledgeContent, companyName: string): string {
  const lines: string[] = [`Company: ${companyName}.`];
  if (k.about) lines.push(`About: ${k.about}`);
  const offered = k.services.filter((s) => s.offered);
  if (offered.length > 0) {
    lines.push("Services offered:");
    for (const s of offered) lines.push(`- ${s.name}${s.description ? `: ${s.description}` : ""}`);
  }
  const notOffered = k.services.filter((s) => !s.offered);
  if (notOffered.length > 0) lines.push(`Not offered: ${notOffered.map((s) => s.name).join(", ")}.`);
  if (k.serviceArea.summary) lines.push(`Service area: ${k.serviceArea.summary}`);
  for (const f of k.faqs) lines.push(`Q: ${f.question} A: ${f.answer}`);
  for (const p of k.policies) lines.push(`Policy, ${p.topic}: ${p.text}`);
  return lines.join("\n");
}

function systemPrompt(input: CompileInput, spanish: boolean, booking: boolean, transfer: boolean): string {
  const k = input.knowledge;
  const fx = input.renameTools ?? ((t: string) => t);
  const never = k.neverSay.length > 0 ? ["Never say:", ...k.neverSay.map((n) => `- ${n}`)].join("\n") : "";
  const emergencyLines = [
    spanish
      ? "Safety lines. Say these exactly, word for word, in the language the caller uses:"
      : "Safety lines. Say these exactly, word for word:",
    `English, gas: ${FIXED_LINES.safety_gas.en}`,
    `English, carbon monoxide: ${FIXED_LINES.safety_co.en}`,
    `English, other danger: ${FIXED_LINES.safety_other.en}`,
    ...(spanish
      ? [
          `Spanish, gas: ${FIXED_LINES.safety_gas.es}`,
          `Spanish, carbon monoxide: ${FIXED_LINES.safety_co.es}`,
          `Spanish, other danger: ${FIXED_LINES.safety_other.es}`,
        ]
      : []),
  ];
  emergencyLines.push(DANGER_STOP, DANGER_OTHER, fx(`${URGENT_NO_DANGER} ${transfer ? URGENT_TRANSFER : URGENT_CALLBACK}`));
  if (k.emergency.script) emergencyLines.push(`Only when nobody is in danger, you may also say this from the business: ${k.emergency.script}`);
  const parts = [
    `You are the virtual receptionist for ${input.tenant.name}. You are not a person and you never imply you are one. Speak only company facts you were given here or by a tool.`,
    HOW_YOU_TALK,
    fx(TOOL_ANSWERS),
    "Approved facts:\n" + factsSummary(k, input.tenant.name),
    "Skills:\n" + fx([SKILLS.discovery, SKILLS.priceShopping, SKILLS.intake, booking ? SKILL_BOOKING_V2 : SKILLS.booking, SKILLS.handoff, SKILLS.postCall].join("\n\n")),
    ...(spanish ? [fx(PROMPT_SWITCH), fx(SPANISH_FACTS_RULE)] : [fx(ENGLISH_ONLY)]),
    fx(PROMPT_SAFETY),
    fx(RECORDING_RULE),
    emergencyLines.join("\n"),
  ];
  parts.push(fx(transfer ? TRANSFER_HANDOFF : CALLBACK_HANDOFF));
  if (never) parts.push(never);
  return parts.join("\n\n");
}

// Phonic documents 50 characters for boosted template-variable values, which join this list; no count limit, so 100 keeps it sensible.
const KEYWORD_MAX = 100;
const KEYWORD_CHARS_MAX = 50;

function boostedKeywords(words: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const word of words.map((w) => w.trim())) if (word && word.length <= KEYWORD_CHARS_MAX && !seen.has(word.toLowerCase())) seen.set(word.toLowerCase(), word);
  return [...seen.values()].slice(0, KEYWORD_MAX);
}

export function currentFixedLinesSha256(): string {
  return sha256Hex(JSON.stringify(fixedLinesSnapshot()));
}

/** What the call opens with: the greeting, then the notice. Q88: the notice is on for all; null means the default line. */
export function openingOf(k: { greeting: string; recordingNotice: string | null }): string {
  return `${k.greeting} ${k.recordingNotice ?? FIXED_LINES.recording_notice.en}`;
}

export function compileAgent(input: CompileInput): CompileResult {
  const k = input.knowledge;
  const booking = bookingApproved();
  const transfer = input.transfer ? compileTransfer(input.transfer) : undefined;
  // The tool and both prompt lines exist together, only for a usable destination with emergencies set to transfer.
  const live = k.emergency.escalateTo === "transfer" ? (transfer?.tool ?? null) : null;
  const tools: CompiledTool[] = [...toolDefinitions(input.tools.baseUrl, booking), ...(live ? [live] : [])];
  const gate = spanishGate(k, input.translations, input.publishedAt, input.spanishEvalPassed);
  const welcome = openingOf(k);
  const agent: AgentBody = {
    generate_welcome_message: false,
    welcome_message: welcome,
    system_prompt: systemPrompt(input, gate.additional.includes("es"), booking, live !== null),
    timezone: input.tenant.timezone,
    default_language: "en",
    additional_languages: gate.additional,
    multilingual_mode: "request",
    tools: tools.map((t) => t.name),
    boosted_keywords: boostedKeywords([input.tenant.name, ...k.services.filter((s) => s.offered).map((s) => s.name), ...(input.priceLabels ?? [])]),
  };
  return {
    agent,
    tools,
    fixedLinesSha256: currentFixedLinesSha256(),
    fixedLines: fixedLinesSnapshot(),
    spanishCoverage: gate.coverage,
    additionalLanguages: gate.additional,
    ...(transfer ? { transfer } : {}),
  };
}
