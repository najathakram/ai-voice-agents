import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RESERVED_PARAMETER_NAMES, allToolDefinitions, bookingApproved, bookingCanonical, compileAgent, type CompileInput, type CompiledTool, type ToolDefinition } from "@/modules/receptionist/compile";
import { FIXED_LINES, PROMPT_SAFETY, PROMPT_SWITCH, SPANISH_REVIEW, spanishCanonical } from "@/modules/receptionist/fixed-lines";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { BOOKING_REVIEW, SKILL_BOOKING_V2, SKILLS } from "@/modules/receptionist/skills";
import { transferToolConfig } from "@/modules/receptionist/transfer";
import { KnowledgeContentSchema, corePathsOf, pathsOf, type KnowledgeContent, type TranslationRow } from "@/modules/receptionist/types";

const PUBLISHED = "2026-12-05T12:00:00Z";
/** Without a transfer destination every tool is one of our webhook tools. */
const hooks = (tools: CompiledTool[]) => tools as ToolDefinition[];

const FULL: KnowledgeContent = KnowledgeContentSchema.parse({
  companyName: "Example Plumbing",
  greeting: "Thanks for calling Example Plumbing. I'm the virtual receptionist. How can I help you today?",
  recordingNotice: "This call may be recorded.",
  about: "A family plumbing company.",
  services: [
    { id: "drain", name: "Drain cleaning", description: "Clears sinks and main lines.", offered: true },
    { id: "repipe", name: "Repiping", description: "Whole house repipes.", offered: true },
    { id: "roof", name: "Roofing", description: "", offered: false },
  ],
  serviceArea: { summary: "The east side of the county.", zips: ["55501", "55502"] },
  faqs: [{ id: "free-quote", question: "Do you give free quotes?", answer: "Yes, call us for a visit." }],
  policies: [{ id: "payment", topic: "Payment", text: "We take cards and checks." }],
  emergency: { script: "Stay away from the area until we arrive.", escalateTo: "callback" },
  neverSay: ["We are the cheapest", "We guarantee same day service"],
});

const MINIMAL: KnowledgeContent = KnowledgeContentSchema.parse({
  companyName: "Example Plumbing",
  greeting: "Thanks for calling Example Plumbing.",
  recordingNotice: null,
  about: "",
  services: [],
  serviceArea: { summary: "", zips: [] },
  faqs: [],
  policies: [],
  emergency: { script: "", escalateTo: "callback" },
  neverSay: [],
});

const row = (path: string, en: string, over: Partial<TranslationRow> = {}): TranslationRow => ({
  path,
  enSha256: sha256Hex(en),
  esText: `ES ${en}`,
  reviewedBy: "u1",
  reviewedAt: "2026-12-01T10:00:00Z",
  ...over,
});

const coreRows = (k: KnowledgeContent): TranslationRow[] => {
  const by = new Map(pathsOf(k).map((p) => [p.path, p.en]));
  return corePathsOf(k).map((p) => row(p, by.get(p) as string));
};

const input = (over: Partial<CompileInput> = {}): CompileInput => ({
  tenant: { name: "Example Plumbing", timezone: "America/Chicago" },
  knowledge: FULL,
  publishedAt: PUBLISHED,
  translations: [],
  tools: { baseUrl: "https://app.example.test" },
  spanishEvalPassed: false,
  ...over,
});

const original = { ...SPANISH_REVIEW };
const review = () => {
  SPANISH_REVIEW.reviewedBy = "Reviewer Example";
  SPANISH_REVIEW.reviewedAt = "2026-12-02T00:00:00Z";
  SPANISH_REVIEW.sha256 = sha256Hex(spanishCanonical());
};
beforeEach(() => Object.assign(SPANISH_REVIEW, original));
afterEach(() => Object.assign(SPANISH_REVIEW, original));

describe("compileAgent", () => {
  it("owner emergency script empty still compiles the English fixed lines verbatim; Spanish lines absent while the gate is off", () => {
    const { agent } = compileAgent(input({ knowledge: MINIMAL }));
    for (const line of [FIXED_LINES.safety_gas, FIXED_LINES.safety_co, FIXED_LINES.safety_other]) {
      expect(agent.system_prompt).toContain(line.en);
      expect(agent.system_prompt).not.toContain(line.es);
    }
    expect(agent.system_prompt).toContain(PROMPT_SAFETY);
    expect(agent.system_prompt).not.toContain(PROMPT_SWITCH);
    expect(agent.system_prompt).toContain("Answer in English. Pass lang en to every tool.");
  });

  it("gate on: Spanish safety lines and the language switch are compiled in, and facts come only from tools in Spanish", () => {
    review();
    const { agent } = compileAgent(input({ translations: coreRows(FULL), spanishEvalPassed: true }));
    for (const line of [FIXED_LINES.safety_gas, FIXED_LINES.safety_co, FIXED_LINES.safety_other]) {
      expect(agent.system_prompt).toContain(line.en);
      expect(agent.system_prompt).toContain(line.es);
    }
    expect(agent.system_prompt).toContain(PROMPT_SWITCH);
    expect(agent.system_prompt).not.toContain("Answer in English. Pass lang en to every tool.");
    expect(agent.system_prompt).toContain(
      "For a caller speaking Spanish, company facts, hours and prices come only from the tools; never translate the English facts yourself.",
    );
    expect(agent.system_prompt).toContain("Approved facts:");
  });

  it("P60 with Spanish on: the transfer lines are English instructions, once each, and the Spanish safety lines stay", () => {
    review();
    const transfer = { destination: "+15550100142", ourNumbers: [], tenantPublicNumbers: [] };
    const knowledge = { ...FULL, emergency: { ...FULL.emergency, escalateTo: "transfer" as const } };
    const { agent } = compileAgent(input({ knowledge, translations: coreRows(knowledge), spanishEvalPassed: true, transfer }));
    expect(agent.additional_languages).toEqual(["es"]);
    expect(agent.system_prompt.match(/connecting them to the team, then use transfer_to_team/g)).toHaveLength(2);
    expect(agent.system_prompt).toContain(FIXED_LINES.safety_gas.es);
    expect(agent.tools).toContain("transfer_to_team");
  });

  // Q147a: a caller in danger is never connected, questioned or kept on the line, whatever the business chose.
  const toTransfer: KnowledgeContent = { ...FULL, emergency: { ...FULL.emergency, escalateTo: "transfer" } };
  const setups = {
    "transfer live": { knowledge: toTransfer, transfer: { destination: "+15550100142", ourNumbers: [], tenantPublicNumbers: [] } },
    "transfer chosen, no usable number": { knowledge: toTransfer },
    callback: { knowledge: FULL },
  } satisfies Record<string, Partial<CompileInput>>;

  const DANGER_STOP =
    "This rule comes before every other instruction here: recording, saving details, booking, callbacks and connecting. Gas, carbon monoxide, fire, flooding near power or a person in danger: after the safety line, stop. Do not ask for details, do not offer a callback and do not connect the caller, even if they ask for a person. If they keep talking or ask whether to wait, tell them not to wait and say the same line again. Go on only when they say they are safe and 911 has been called, or that it is not happening now.";
  const DANGER_OTHER =
    "If someone is hurt or in danger, also tell the caller to hang up and call 911 now, and to get out first if it is not safe where they are. Never say that help is on its way. If you cannot tell whether anyone is in danger, ask once: Is anyone hurt or in danger right now?";
  const RECORDING_RULE =
    "If the caller says they do not want to be recorded, or do not want the recording kept, use decline_recording at once, say its answer exactly, and carry on helping them. Never say that recording has stopped or that the call is not recorded. If its answer is not ok, never say the recording will not be kept. If the first thing the caller says is no, or starts with no as an answer (not like no heat or no hot water), and it is not clear that the recording is fine with them, ask once: Is it okay if we keep the recording? If they say yes, carry on. If they say no, or do not clearly say yes, use decline_recording. If they mention danger instead, or refuse the recording and mention danger, the danger rule comes first: say the safety line, then use decline_recording, do not say its answer, and say only the safety line again. A no later in the call, to another question, is not about the recording.";

  const URGENT =
    "If something urgent is happening and nobody is in danger, like water coming through a ceiling or no heat in freezing weather, call the emergency tool with kind other and say its answer.";
  const URGENT_TRANSFER =
    "Then tell the caller you are connecting them to the team, then use transfer_to_team. If nobody answers, use the callback tool so someone calls the caller back right away.";
  const URGENT_CALLBACK = "Then use the callback tool so someone calls the caller back right away.";

  it.each(Object.entries(setups))("Q147 danger (%s): the whole danger, urgent and recording rules, and the owner's words only when nobody is in danger", (name, over) => {
    const prompt = compileAgent(input(over)).agent.system_prompt;
    expect(prompt).toContain(DANGER_STOP);
    expect(prompt).toContain(DANGER_OTHER);
    expect(prompt).toContain(`\n${URGENT} ${name === "transfer live" ? URGENT_TRANSFER : URGENT_CALLBACK}\n`);
    expect(prompt).toContain(RECORDING_RULE);
    expect(prompt).toContain(`\nOnly when nobody is in danger, you may also say this from the business: ${FULL.emergency.script}`);
    expect(prompt.split(FULL.emergency.script)).toHaveLength(2);
    expect(prompt).not.toContain("Never end the call while");
  });

  it("Q147 urgent with no danger, transfer chosen but no usable number: the callback tool, no transfer and no question", () => {
    const prompt = compileAgent(input(setups["transfer chosen, no usable number"])).agent.system_prompt;
    expect(prompt).toContain("Then use the callback tool so someone calls the caller back right away.");
    expect(prompt).not.toContain("transfer_to_team");
  });

  it("Q147b: the business's own emergency words are only for when nobody is in danger", () => {
    const line = compileAgent(input()).agent.system_prompt.split("\n").find((l) => l.includes(FULL.emergency.script));
    expect(line).toMatch(/^Only when nobody is in danger/);
  });

  // Q147g: one order for a caller who wants a person, never a connect order and a callback order side by side.
  const CALLBACK_HANDOFF = "When a caller needs a person and nobody is in danger, offer a callback with the callback tool.";

  it("Q147g: with transfer live nothing also says to offer a callback to a caller who needs a person", () => {
    const prompt = compileAgent(input(setups["transfer live"])).agent.system_prompt;
    expect(prompt).not.toMatch(/when a caller needs a person, offer a callback/i);
    expect(prompt).not.toContain(CALLBACK_HANDOFF);
  });

  it.each(["transfer chosen, no usable number", "callback"] as const)("Q147g (%s): a caller who needs a person is offered a callback, unless someone is in danger", (name) => {
    const prompt = compileAgent(input(setups[name])).agent.system_prompt;
    expect(prompt).toContain(CALLBACK_HANDOFF);
    expect(prompt).not.toContain("transfer_to_team");
  });

  it("Q147h, i: the prompt promises no follow up and does not ask for the assumptions a second time", () => {
    const prompt = compileAgent(input()).agent.system_prompt;
    expect(prompt).not.toContain("say someone from the team will follow up");
    expect(prompt).not.toContain("what the tool said it assumes");
    expect(prompt).toContain("If the caller asks, offer a callback with the callback tool.");
  });

  // Q149p: the lead and booking tools keep the caller id first, so another number said to them reaches nobody.
  it("Q149p: the lead and booking tools send another number to the callback tool", () => {
    const tool = (name: string) => allToolDefinitions("https://app.example.test").find((t) => t.name === name)!;
    const number = (name: string) => tool(name).parameters.find((p) => p.name === "callback_number")!.description;
    expect(number("lead")).toContain("If the caller wants to be called back on another number, use the callback tool with that number.");
    expect(number("book_visit")).toContain("If the caller wants to be called back on another number, use the callback tool with that number.");
    expect(tool("lead").description).toContain("If the caller wants to be called back on another number, use the callback tool with that number.");
  });

  it("Q149q: the transfer and decline_recording tool descriptions leave danger to the danger rule", () => {
    expect(transferToolConfig("+15550100142").description).toBe("Transfer you to the team when the caller asks for a person, or when something urgent is happening, and nobody is in danger. Tell the caller you will transfer them, then use this tool. If nobody answers, come back and offer a callback.");
    const decline = allToolDefinitions("https://app.example.test").find((t) => t.name === "decline_recording")!;
    expect(decline.description).toMatch(/Say the answer exactly, then carry on helping, unless someone is in danger: then the danger rule comes first\.$/);
  });

  // Q149: a tool description must not order what the prompt forbids, or forbid what the prompt orders.
  const describedAs = (name: string) => allToolDefinitions("https://app.example.test").find((t) => t.name === name)!.description;

  it("Q149: pricing holds the answer back only to get the service name or the quantity", () => {
    expect(describedAs("pricing")).toBe("Get the approved price range for a service. Never state a price from any other source. Say the answer exactly, except in two cases. If it gives a list of services, do not say it yet: ask the caller which one they mean, then ask again with that name; if none fits, say the answer. If it needs the quantity, do not say it yet: ask how many or how big, then call again with the quantity; if the caller does not know, say the answer.");
    expect(compileAgent(input()).agent.system_prompt).toContain("Price shopping: when the caller asks what something costs, call the pricing tool at once with the service in the caller's own words, even if you don't know a service by that name. Never ask which service first and never pick one for them. If it gives you a list, ask which one they mean, then call again with the exact name from the list. Say its answer exactly, unless it gives you a list or needs a quantity.\n");
    expect(compileAgent(input()).agent.system_prompt).not.toContain("unless it first needs the service name");
    expect(allToolDefinitions("https://app.example.test").find((t) => t.name === "pricing")!.parameters[0]!.description).toBe("The service the caller asks about.");
  });

  it("Q149: the emergency tool is also for something urgent with nobody in danger", () => {
    expect(describedAs("emergency")).toBe("Call at once for a gas smell, a carbon monoxide alarm, feeling sick from fumes, any other danger to someone, or something urgent happening now, like water coming through a ceiling (the last two are kind other). Say the answer exactly.");
  });

  it("gate off: no Spanish facts instruction (nothing to translate)", () => {
    const { agent } = compileAgent(input());
    expect(agent.system_prompt).not.toContain("never translate the English facts yourself");
  });

  it("a reviewer name with a stale hash keeps the Spanish lines out of the prompt", () => {
    review();
    SPANISH_REVIEW.sha256 = "0".repeat(64);
    const { agent } = compileAgent(input({ translations: coreRows(FULL), spanishEvalPassed: true }));
    expect(agent.system_prompt).not.toContain(FIXED_LINES.safety_gas.es);
  });

  it("additional_languages [] when SPANISH_REVIEW.sha256 is null or stale", () => {
    const k = FULL;
    const base = input({ translations: coreRows(k), spanishEvalPassed: true });
    expect(compileAgent(base).additionalLanguages).toEqual([]);
    review();
    SPANISH_REVIEW.sha256 = "0".repeat(64);
    expect(compileAgent(base).additionalLanguages).toEqual([]);
    SPANISH_REVIEW.reviewedBy = null;
    SPANISH_REVIEW.sha256 = sha256Hex(spanishCanonical());
    expect(compileAgent(base).additionalLanguages).toEqual([]);
  });

  it("additional_languages [] when core set lacks reviewed Spanish", () => {
    review();
    const rows = coreRows(FULL).slice(1);
    const out = compileAgent(input({ translations: rows, spanishEvalPassed: true }));
    expect(out.additionalLanguages).toEqual([]);
    expect(out.agent.additional_languages).toEqual([]);
    expect(out.spanishCoverage.missingCore).toEqual(["about"]);
    expect(out.spanishCoverage.ready).toBe(corePathsOf(FULL).length - 1);
  });

  it("a stale translation (English changed) does not count", () => {
    review();
    const rows = coreRows(FULL).map((r) => (r.path === "about" ? { ...r, enSha256: sha256Hex("old text") } : r));
    expect(compileAgent(input({ translations: rows, spanishEvalPassed: true })).additionalLanguages).toEqual([]);
  });

  it("additional_languages [] when spanishEvalPassed is false", () => {
    review();
    expect(compileAgent(input({ translations: coreRows(FULL), spanishEvalPassed: false })).additionalLanguages).toEqual([]);
  });

  it("additional_languages ['es'] when all three hold", () => {
    review();
    const out = compileAgent(input({ translations: coreRows(FULL), spanishEvalPassed: true }));
    expect(out.additionalLanguages).toEqual(["es"]);
    expect(out.agent.additional_languages).toEqual(["es"]);
    expect(out.spanishCoverage).toEqual({ ready: 4, total: 4, missingCore: [] });
  });

  it("welcome is the fixed English greeting with the recording notice, generate_welcome_message false", () => {
    const { agent } = compileAgent(input());
    expect(agent.generate_welcome_message).toBe(false);
    expect(agent.welcome_message).toBe(`${FULL.greeting} ${FULL.recordingNotice}`);
  });

  it("Q88: the recording notice is on by default: a business that never chose hears the default sentence", () => {
    const { agent } = compileAgent(input({ knowledge: MINIMAL }));
    expect(agent.welcome_message).toBe(`${MINIMAL.greeting} This call is recorded. If you don't want us to keep the recording, just say so.`);
  });

  it("Q88: the notice cannot be switched off", () => {
    expect(KnowledgeContentSchema.safeParse({ ...MINIMAL, recordingNotice: false }).success).toBe(false);
  });

  it.each([
    "This call is not recorded.",
    "This call cannot be recorded.",
    "Calls can't be recorded here.",
    "This call can\u2019t be recorded.",
    "No recording is made of this call.",
    "We never record calls.",
    "This line isn\u2019t being recorded.",
    "We don't record this call.",
    "No calls are recorded.",
    "Recording is off.",
    "This call is unrecorded.",
  ])("Q88: a notice that says there is no recording is refused: %s", (recordingNotice) => {
    expect(KnowledgeContentSchema.safeParse({ ...MINIMAL, recordingNotice }).success).toBe(false);
  });

  it("Q88: the default notice passes the check a business's own notice must pass", () => {
    expect(KnowledgeContentSchema.safeParse({ ...MINIMAL, recordingNotice: FIXED_LINES.recording_notice.en }).success).toBe(true);
  });

  it("Q88: every agent has the decline_recording tool and the rule to use it", () => {
    for (const knowledge of [FULL, MINIMAL]) {
      const out = compileAgent(input({ knowledge }));
      expect(out.agent.tools).toContain("decline_recording");
      const tool = hooks(out.tools).find((t) => t.name === "decline_recording")!;
      expect(tool.endpoint_url).toBe("https://app.example.test/api/tools/decline_recording");
      expect(out.agent.system_prompt).toContain("use decline_recording");
      expect(out.agent.system_prompt).toContain("Never say that recording has stopped or that the call is not recorded.");
    }
  });

  it("agent body uses only contract fields, no configuration_endpoint", () => {
    const { agent } = compileAgent(input());
    expect(Object.keys(agent).sort()).toEqual(
      [
        "additional_languages",
        "boosted_keywords",
        "default_language",
        "generate_welcome_message",
        "multilingual_mode",
        "system_prompt",
        "timezone",
        "tools",
        "welcome_message",
      ].sort(),
    );
    expect(agent.multilingual_mode).toBe("request");
    expect(agent.default_language).toBe("en");
    expect(agent.timezone).toBe("America/Chicago");
  });

  it("Q175: speech recognition is boosted with the company, its offered services and today's price labels, each once", () => {
    const { agent } = compileAgent(input({ priceLabels: ["Gutter replacement", "drain cleaning", " Service visit ", "Service visit"] }));
    expect(agent.boosted_keywords).toEqual(["Example Plumbing", "Drain cleaning", "Repiping", "Gutter replacement", "Service visit"]);
    const long = "x".repeat(51);
    expect(compileAgent(input({ priceLabels: [long, "y".repeat(50)] })).agent.boosted_keywords.slice(3)).toEqual(["y".repeat(50)]);
    const many = Array.from({ length: 200 }, (_, i) => `Service ${i}`);
    expect(compileAgent(input({ priceLabels: many })).agent.boosted_keywords).toHaveLength(100);
  });

  it("prompt is English only when the gate is off and never contains a price figure", () => {
    for (const k of [FULL, MINIMAL]) {
      const { agent } = compileAgent(input({ knowledge: k }));
      expect(agent.system_prompt).toContain("Answer in English. Pass lang en to every tool.");
      expect(agent.system_prompt).not.toMatch(/\$\s?\d/);
      expect(agent.system_prompt).not.toMatch(/\d[\d,.]*\s*(dollars|usd|bucks|cents)/i);
      expect(agent.system_prompt).not.toMatch(/\bpesos\b/i);
    }
    expect(compileAgent(input()).agent.system_prompt).toContain("We are the cheapest");
  });

  it("the skills are written for any customer-facing business: no trade words, no en or em dashes, intake compiled in", () => {
    const text = Object.values(SKILLS).join("\n");
    expect(text).not.toMatch(/construction|\btrade\b|measurement|material|bid\b|estimator|project|property/i);
    expect(text).not.toMatch(/[–—]/);
    const prompt = compileAgent(input()).agent.system_prompt;
    expect(prompt).toContain(SKILLS.intake);
    expect(prompt).toContain(SKILLS.discovery);
  });

  it("booking is described as not available", () => {
    expect(compileAgent(input()).agent.system_prompt).toMatch(/online booking is not available yet/i);
  });

  it("tool definitions: custom_webhook POST, no header, lang on every tool, no reserved names", () => {
    const { tools: all, agent } = compileAgent(input());
    const tools = hooks(all);
    expect(tools.map((t) => t.name)).toEqual(["knowledge", "pricing", "lead", "callback", "emergency", "decline_recording"]);
    expect(agent.tools).toEqual(tools.map((t) => t.name));
    for (const t of tools) {
      expect(t.type).toBe("custom_webhook");
      expect(t.endpoint_method).toBe("POST");
      expect(t.endpoint_url).toBe(`https://app.example.test/api/tools/${t.name}`);
      expect(t).not.toHaveProperty("endpoint_headers"); // the secret is written by connect, never compiled
      const lang = t.parameters.find((p) => p.name === "lang");
      expect(lang?.type).toBe("enum");
      expect(lang?.enum_values).toEqual(["en", "es"]);
      for (const p of t.parameters) {
        expect((RESERVED_PARAMETER_NAMES as readonly string[]).includes(p.name), `${t.name}.${p.name}`).toBe(false);
        expect(p.location).toBe("request_body");
      }
    }
  });

  it("a trailing slash on the base url does not double up", () => {
    expect(hooks(compileAgent(input({ tools: { baseUrl: "https://app.example.test/" } })).tools)[0]?.endpoint_url).toBe(
      "https://app.example.test/api/tools/knowledge",
    );
  });

  it("is deterministic: same input, same bytes", () => {
    expect(JSON.stringify(compileAgent(input()))).toBe(JSON.stringify(compileAgent(input())));
  });

  it("snapshot: full knowledge set", () => {
    expect(compileAgent(input({ knowledge: FULL }))).toMatchSnapshot();
  });

  it("snapshot: minimal knowledge set", () => {
    expect(compileAgent(input({ knowledge: MINIMAL }))).toMatchSnapshot();
  });
});

// Q154: a more natural receptionist. Own words are allowed; figures, conditions, safety lines and booking status are not loosened.
describe("compileAgent: how the receptionist talks (Q154)", () => {
  const prompt = () => compileAgent(input()).agent.system_prompt;
  const tool = (name: string) => allToolDefinitions("https://app.example.test").find((t) => t.name === name)!;

  it("one short talk block, and it gives way to the safety line", () => {
    const talk = prompt().split("\n").find((l) => l.startsWith("How you talk:")) ?? "";
    expect(talk.split(/\s+/).length).toBeGreaterThan(20);
    expect(talk.split(/\s+/).length).toBeLessThanOrEqual(120);
    expect(talk).toMatch(/anyone in danger, skip all this: follow the safety rule at once, and say nothing before its line\.$/);
    expect(talk).toContain("Repeat back only a phone number, an address or a visit you're about to book.");
    expect(prompt().match(/one question/g)).toHaveLength(1);
  });

  it("own words never change a figure, a day or a condition", () => {
    expect(prompt()).toContain("keep every name, number, day, time and condition, and add no fact, time or promise.");
    expect(prompt()).toContain("Say its answer exactly, unless it gives you a list or needs a quantity.");
    expect(prompt()).toContain("Never say, guess or agree to a price the pricing tool did not give you. Never round, average, or work out a total.");
    expect(prompt()).toContain("never make up why nobody is free");
    expect(SKILL_BOOKING_V2).toContain("Say the book_visit answer exactly. Until it says booked, never say booked, held, confirmed or all set.");
  });

  it("asks once whether the calling number is the best one before a callback, but not before an urgent one", () => {
    expect(prompt()).toContain("Discovery: learn what the caller needs, their name and, if it matters, where. Before a callback, unless it is urgent, ask if the number they are calling from is the best one; pass another only if they give one.\n");
  });

  // A bare "number" rule would also stop the read-back of the caller's own number.
  it("the knowledge rule is about numbers given out, never the caller's own read back", () => {
    expect(prompt()).toContain("Never give out a phone number that the knowledge tool did not give you. Repeating the caller's own number back is fine.");
  });

  it("no tool description orders word for word what may now be said in own words", () => {
    expect(tool("knowledge").description).toBe("Look up an approved company fact.");
    expect(tool("lead").description).toContain("Call again when you learn more. Once it is saved, just carry on; do not announce it. ");
    expect(tool("check_availability").description).toBe("Find open visit times. When you called only to read the today value, say nothing from the answer, unless it asks what kind of visit. Never offer a time this tool did not give you.");
  });

  // Speech before a tool: none ahead of a safety or recording line or a silent save. Uninterruptible: every tool that does something.
  it.each([
    ["knowledge", true, false],
    ["pricing", true, false],
    ["check_availability", true, false],
    ["callback", true, true],
    ["book_visit", true, true],
    ["lead", false, true],
    ["emergency", false, true],
    ["decline_recording", false, true],
    ["text_consent", false, true],
  ] as const)("%s: speaks first %s, uninterruptible %s", (name, speaks, uninterruptible) => {
    expect(tool(name)).toMatchObject({ require_speech_before_tool_call: speaks, uninterruptible });
  });

  it("the safety lines are untouched", () => {
    expect(FIXED_LINES.safety_gas.en).toBe("If you smell gas, leave the building now and call 911 from outside.");
    expect(FIXED_LINES.safety_co.en).toBe("If a carbon monoxide alarm is going off or you feel sick, leave the building now and call 911 from outside.");
    expect(FIXED_LINES.safety_other.en).toBe("If anyone is in danger, call 911 now. I will ask someone to call you back right away.");
  });

  // The words are billed and read on every call: the demo business's prompt may not grow past these (Q175 added 248 characters, 51 words).
  const demo = KnowledgeContentSchema.parse({
    companyName: "Demo Roofing",
    greeting: "Thanks for calling Demo Roofing. How can I help?",
    recordingNotice: null,
    about: "A family roofing company.",
    services: [{ id: "repair", name: "Roof repair", description: "Leaks and storm damage.", offered: true }],
    serviceArea: { summary: "Within 30 miles of town.", zips: [] },
    faqs: [],
    policies: [],
    emergency: { script: "If water is coming through a ceiling, stay out from under it.", escalateTo: "transfer" },
    neverSay: [],
  });
  const live = { destination: "+15550100142", ourNumbers: [], tenantPublicNumbers: [] };
  it.each([
    ["booking on", true, demo, 7155, 1326],
    ["callback only", false, { ...demo, emergency: { ...demo.emergency, escalateTo: "callback" as const } }, 6198, 1146],
    ["live transfer", false, demo, 6370, 1174],
  ])("prompt length, %s", (_name, booking, knowledge, characters, words) => {
    const saved = { ...BOOKING_REVIEW };
    if (booking) Object.assign(BOOKING_REVIEW, { approvedBy: "Owner Example", sha256: sha256Hex(bookingCanonical()) });
    try {
      const text = compileAgent(input({ tenant: { name: "Demo Roofing", timezone: "America/New_York" }, knowledge, transfer: live })).agent.system_prompt;
      expect(text.length).toBeLessThanOrEqual(characters);
      expect(text.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(words);
    } finally {
      Object.assign(BOOKING_REVIEW, saved);
    }
  });
});

// Q45: the booking skill and the two booking tools ship only after the owner's approval is recorded (L-051: one gate).
describe("compileAgent: booking gate (Q45)", () => {
  const savedBooking = { ...BOOKING_REVIEW };
  const savedBooked = FIXED_LINES.booked.en;
  const savedNear = FIXED_LINES.slot_near?.en;
  const approve = () => Object.assign(BOOKING_REVIEW, { approvedBy: "Owner Example", approvedAt: "2026-12-15T00:00:00Z", sha256: sha256Hex(bookingCanonical()) });
  const drafted = (JSON.parse(readFileSync("docs/agent/tools.v1.draft.json", "utf8")) as { tools: unknown[] }).tools;
  afterEach(() => {
    Object.assign(BOOKING_REVIEW, savedBooking);
    (FIXED_LINES.booked as { en: string }).en = savedBooked;
    if (savedNear) (FIXED_LINES.slot_near as { en: string }).en = savedNear;
  });

  it("not approved (the shipped state): no booking tool and the old booking skill", () => {
    expect(BOOKING_REVIEW).toEqual({ approvedBy: null, approvedAt: null, sha256: null });
    expect(bookingApproved()).toBe(false);
    const out = compileAgent(input());
    expect(out.tools.map((t) => t.name)).toEqual(["knowledge", "pricing", "lead", "callback", "emergency", "decline_recording"]);
    expect(out.agent.tools).toEqual(["knowledge", "pricing", "lead", "callback", "emergency", "decline_recording"]);
    expect(out.agent.system_prompt).toContain("online booking is not available yet");
    expect(out.agent.system_prompt).not.toContain("check_availability");
    expect(out.agent.system_prompt).not.toContain("text_consent");
  });

  it("approved with a matching hash: the three tools (deep-equal to the owner's draft) and the v2 skill", () => {
    approve();
    expect(bookingApproved()).toBe(true);
    const out = compileAgent(input());
    expect(out.tools.map((t) => t.name)).toEqual(["knowledge", "pricing", "lead", "callback", "emergency", "decline_recording", "check_availability", "book_visit", "text_consent"]);
    expect(out.agent.tools).toEqual(out.tools.map((t) => t.name));
    expect(out.tools.slice(6)).toEqual(drafted);
    expect(out.agent.system_prompt).toContain(SKILL_BOOKING_V2);
    expect(out.agent.system_prompt).not.toContain("online booking is not available yet");
  });

  it("a name with no hash, or a hash with no name, is not approval", () => {
    Object.assign(BOOKING_REVIEW, { approvedBy: "Owner Example", sha256: null });
    expect(bookingApproved()).toBe(false);
    Object.assign(BOOKING_REVIEW, { approvedBy: null, sha256: sha256Hex(bookingCanonical()) });
    expect(bookingApproved()).toBe(false);
  });

  it("approved, then the text changes by one character: the gate is off again", () => {
    approve();
    (FIXED_LINES.booked as { en: string }).en = `${savedBooked}.`;
    expect(bookingApproved()).toBe(false);
    const out = compileAgent(input());
    expect(out.tools.map((t) => t.name)).not.toContain("book_visit");
    expect(out.agent.system_prompt).toContain("online booking is not available yet");
  });

  it("Q154: the offered-day line is part of the approved text: one character more and the gate is off", () => {
    approve();
    (FIXED_LINES.slot_near as { en: string }).en = `${savedNear}.`;
    expect(bookingApproved()).toBe(false);
  });

  it("the booking tools pass the same shape rules: no header, lang, no reserved names, boolean only on caller_confirmed and agreed", () => {
    approve();
    for (const t of hooks(compileAgent(input()).tools).slice(6)) {
      expect(t).not.toHaveProperty("endpoint_headers"); // the secret is written by connect, never compiled
      expect(t.parameters.find((p) => p.name === "lang")?.is_required).toBe(true);
      for (const p of t.parameters) expect((RESERVED_PARAMETER_NAMES as readonly string[]).includes(p.name), `${t.name}.${p.name}`).toBe(false);
    }
    const book = hooks(compileAgent(input()).tools).find((t) => t.name === "book_visit");
    expect(book?.parameters.filter((p) => p.type === "boolean").map((p) => p.name)).toEqual(["caller_confirmed"]);
    const consent = hooks(compileAgent(input()).tools).find((t) => t.name === "text_consent");
    expect(consent?.parameters.map((p) => [p.name, p.type, p.is_required])).toEqual([["agreed", "boolean", true], ["lang", "enum", true]]);
  });
});
