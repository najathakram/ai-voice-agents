/**
 * Compile approved knowledge into a Phonic agent body and tool definitions (contracts 1.6, 1.8).
 * Pure and deterministic: same input, same bytes. No clock, no network, no price figures.
 * Spanish stays off unless the gate (review hash, core coverage, eval) passes.
 */
import type { Phonic } from "phonic";
import { FIXED_LINES, PROMPT_SAFETY, PROMPT_SWITCH, fixedLinesSnapshot, spanishLinesReviewed } from "./fixed-lines";
import { pickSpanish, sha256Hex } from "./i18n";
import { SKILLS } from "./skills";
import { compileTransfer, type TransferCompiled, type TransferInput } from "./transfer";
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
  /** The tenant's ONE active approved transfer destination. Omitted: no transfer tool is considered. */
  transfer?: TransferInput;
}

export interface ToolParameter {
  name: string;
  type: "string" | "number" | "enum";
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
  endpoint_headers: { Authorization: string };
  endpoint_timeout_ms: number;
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
  tools: ToolName[];
}

export interface SpanishCoverage {
  ready: number;
  total: number;
  missingCore: string[];
}

export interface CompileResult {
  agent: AgentBody;
  tools: ToolDefinition[];
  fixedLinesSha256: string;
  fixedLines: ReturnType<typeof fixedLinesSnapshot>;
  spanishCoverage: SpanishCoverage;
  additionalLanguages: Lang[];
  /** Present only when `transfer` was given. Compiled, never pushed (L4, BLK-02). */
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
const LANG = choice("lang", "The language the caller is speaking now: en or es.", ["en", "es"], true);

function toolDefinitions(baseUrl: string): ToolDefinition[] {
  const base = baseUrl.replace(/\/+$/, "");
  const def = (name: ToolName, description: string, parameters: ToolParameter[]): ToolDefinition => ({
    name,
    description,
    type: "custom_webhook",
    execution_mode: "sync",
    endpoint_method: "POST",
    endpoint_url: `${base}/api/tools/${name}`,
    endpoint_headers: { Authorization: "Bearer {{tool_secret}}" },
    endpoint_timeout_ms: TOOL_TIMEOUT_MS,
    parameters: [...parameters, LANG],
  });
  return [
    def("knowledge", "Look up an approved company fact. Say the answer exactly.", [
      choice("topic", "What the caller asks about.", KNOWLEDGE_TOPICS, true),
      str("question", "The caller's question in a few words."),
    ]),
    def("pricing", "Get the approved price range for a service. Say the answer exactly. Never state a price from any other source.", [
      str("service_key", "The service the caller asks about.", true),
      { name: "quantity", type: "number", description: "Size or amount the caller gave, if any.", is_required: false, location: "request_body" },
      choice("ask", "Set when the caller asks for a discount or a price match.", ["range", "discount", "price_match"]),
    ]),
    def("lead", "Save what the caller told you about their project. Call again when you learn more.", [
      str("caller_name", "The caller's name."),
      str("callback_number", "A number to call back, as the caller said it."),
      str("scope", "What the caller needs done."),
      str("site_address", "Where the work is."),
      str("timeline", "When the caller wants it done."),
      str("budget_said", "A budget the caller stated. Leave empty if none."),
    ]),
    def("callback", "Ask someone to call the caller back.", [
      str("reason", "Why the caller needs a call back.", true),
      str("best_time", "The best time to call."),
      str("callback_number", "A number to call, as the caller said it."),
    ]),
    def("emergency", "Call at once for a gas smell, a carbon monoxide alarm, feeling sick from fumes, or any other danger to someone (kind other). Say the answer exactly.", [
      choice("kind", "The kind of emergency.", EMERGENCY_KINDS, true),
    ]),
  ];
}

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

const ENGLISH_ONLY = "Answer in English. Pass lang en to every tool.";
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

function systemPrompt(input: CompileInput, spanish: boolean): string {
  const k = input.knowledge;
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
  if (k.emergency.script) emergencyLines.push(`Extra owner guidance for emergencies, said after the safety line: ${k.emergency.script}`);
  emergencyLines.push(
    k.emergency.escalateTo === "transfer"
      ? "After the safety line, ask whether the caller wants someone to call them back right away, and use the callback tool."
      : "After the safety line, use the callback tool so someone calls the caller back right away.",
  );
  const parts = [
    `You are the virtual receptionist for ${input.tenant.name}. You are not a person and you never imply you are one. Keep answers short and natural, one question at a time. Speak only company facts you were given here or by a tool.`,
    "Approved facts:\n" + factsSummary(k, input.tenant.name),
    "Skills:\n" + [SKILLS.discovery, SKILLS.priceShopping, SKILLS.constructionIntake, SKILLS.booking, SKILLS.handoff, SKILLS.postCall].join("\n\n"),
    ...(spanish ? [PROMPT_SWITCH, SPANISH_FACTS_RULE] : [ENGLISH_ONLY]),
    PROMPT_SAFETY,
    emergencyLines.join("\n"),
  ];
  if (never) parts.push(never);
  return parts.join("\n\n");
}

export function currentFixedLinesSha256(): string {
  return sha256Hex(JSON.stringify(fixedLinesSnapshot()));
}

export function compileAgent(input: CompileInput): CompileResult {
  const k = input.knowledge;
  const tools = toolDefinitions(input.tools.baseUrl);
  const gate = spanishGate(k, input.translations, input.publishedAt, input.spanishEvalPassed);
  const welcome = k.recordingNotice ? `${k.greeting} ${k.recordingNotice}` : k.greeting;
  const agent: AgentBody = {
    generate_welcome_message: false,
    welcome_message: welcome,
    system_prompt: systemPrompt(input, gate.additional.includes("es")),
    timezone: input.tenant.timezone,
    default_language: "en",
    additional_languages: gate.additional,
    multilingual_mode: "request",
    tools: tools.map((t) => t.name),
  };
  return {
    agent,
    tools,
    fixedLinesSha256: currentFixedLinesSha256(),
    fixedLines: fixedLinesSnapshot(),
    spanishCoverage: gate.coverage,
    additionalLanguages: gate.additional,
    ...(input.transfer ? { transfer: compileTransfer(input.transfer) } : {}),
  };
}
