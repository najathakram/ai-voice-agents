import { describe, expect, it } from "vitest";
import { allToolDefinitions, bookingCanonical } from "@/modules/receptionist/compile";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { BOOKING_REVIEW } from "@/modules/receptionist/skills";
import { compileForAgent } from "@/modules/receptionist/releases";
import { providerPrompt, providerToolName } from "@/modules/receptionist/tool-names";
import { KnowledgeContentSchema, TOOL_NAMES } from "@/modules/receptionist/types";

const AGENT = "0f3a9c1e-77b2-4d5a-8c10-aabbccddeeff";
const SUFFIX = "0f3a9c1e77b2";

describe("provider tool names", () => {
  it("are snake_case: the plain name and the first 12 hex characters of the agent id", () => {
    expect(providerToolName("check_availability", AGENT)).toBe(`check_availability_${SUFFIX}`);
    expect(providerToolName("knowledge", AGENT.toUpperCase())).toBe(`knowledge_${SUFFIX}`);
    for (const n of TOOL_NAMES) expect(providerToolName(n, AGENT)).toMatch(/^[a-z]+(_[a-z]+)*_[0-9a-f]{12}$/);
  });

  it("two agents never share a tool name", () => {
    expect(providerToolName("lead", AGENT)).not.toBe(providerToolName("lead", "ffffffff-0000-4000-8000-000000000000"));
  });

  it("every mention of a tool in the prompt moves to the provider name; nothing else changes", () => {
    const out = providerPrompt("Use the knowledge tool. Then call book_visit and check_availability. Never say a lead is a pricing guess.", AGENT);
    expect(out).toBe(`Use the knowledge_${SUFFIX} tool. Then call book_visit_${SUFFIX} and check_availability_${SUFFIX}. Never say a lead is a pricing guess.`);
  });

  it("the transfer tool, its place on the agent and both prompt lines move to the provider name together", () => {
    const knowledge = KnowledgeContentSchema.parse({
      companyName: "Acme Roofing", greeting: "Hello from Acme.", recordingNotice: null, about: "", services: [], serviceArea: { summary: "", zips: [] },
      faqs: [], policies: [], emergency: { script: "", escalateTo: "transfer" }, neverSay: [],
    });
    const p = compileForAgent(
      { tenant: { name: "Acme Roofing", timezone: "America/Chicago" }, knowledge, publishedAt: new Date(0), translations: [], tools: { baseUrl: "https://app.example.test" }, spanishEvalPassed: false, transfer: { destination: "+15550100123", ourNumbers: [], tenantPublicNumbers: [] } },
      AGENT,
    );
    expect(p.agent.tools).toContain(`transfer_to_team_${SUFFIX}`);
    expect(p.tools.at(-1)).toMatchObject({ name: `transfer_to_team_${SUFFIX}`, type: "built_in_transfer_to_phone_number", phone_number: "+15550100123" });
    expect(p.agent.system_prompt.match(/transfer_to_team(?!_[0-9a-f]{12})/g)).toBeNull();
    expect(p.agent.system_prompt.match(new RegExp(`transfer_to_team_${SUFFIX}`, "g"))).toHaveLength(2);
  });

  it("a compiled config (booking approved, so all nine tools) names no plain tool anywhere: not in the agent's list, the tools, or the prompt", () => {
    const saved = { ...BOOKING_REVIEW };
    BOOKING_REVIEW.approvedBy = "owner";
    BOOKING_REVIEW.sha256 = sha256Hex(bookingCanonical());
    const knowledge = KnowledgeContentSchema.parse({
      companyName: "Acme Roofing", greeting: "Hello from Acme.", recordingNotice: null, about: "", services: [], serviceArea: { summary: "", zips: [] },
      faqs: [], policies: [], emergency: { script: "", escalateTo: "callback" }, neverSay: [],
    });
    const { compiled: c, ...p } = compileForAgent(
      { tenant: { name: "Acme Roofing", timezone: "America/Chicago" }, knowledge, publishedAt: new Date(0), translations: [], tools: { baseUrl: "https://app.example.test" }, spanishEvalPassed: false },
      AGENT,
    );
    expect(p.agent.tools).toEqual(c.agent.tools.map((n) => `${n}_${SUFFIX}`));
    expect(p.tools.map((t) => t.name)).toEqual(c.tools.map((t) => `${t.name}_${SUFFIX}`));
    expect(JSON.stringify(p.tools)).not.toContain("endpoint_headers");
    for (const t of p.tools as unknown as { endpoint_url: string }[]) expect(t.endpoint_url).toMatch(/\/api\/tools\/[a-z_]+$/); // routes keep the plain name
    expect(p.agent.system_prompt).not.toMatch(/\b(knowledge|pricing|lead|callback|emergency) tool\b/);
    expect(p.agent.system_prompt).not.toMatch(/\b(check_availability|book_visit|text_consent)\b(?!_[0-9a-f]{12})/);
    expect(p.agent.system_prompt).toContain(`book_visit_${SUFFIX}`);
    expect(p.agent.tools).toContain(`text_consent_${SUFFIX}`);
    // Descriptions and parameters too (the URL keeps the plain route name).
    expect(JSON.stringify(p.tools.map((t) => ({ ...t, endpoint_url: undefined })))).not.toMatch(/\b(check_availability|book_visit|text_consent)\b(?!_[0-9a-f]{12})/);
    expect(allToolDefinitions("https://app.example.test").length).toBe(TOOL_NAMES.length);
    expect(c.tools).toHaveLength(TOOL_NAMES.length);
    Object.assign(BOOKING_REVIEW, saved);
  });

  it("the business's own words are never renamed: only our fixed lines are", () => {
    const knowledge = KnowledgeContentSchema.parse({
      companyName: "Acme Roofing", greeting: "Hello. Ask me about the pricing tool or check_availability.", recordingNotice: null, about: "We call it the lead tool.", services: [], serviceArea: { summary: "", zips: [] },
      faqs: [{ id: "f1", question: "What is the knowledge tool?", answer: "Our pricing tool and book_visit are internal names." }], policies: [], emergency: { script: "Use the callback tool at home.", escalateTo: "callback" }, neverSay: ["the emergency tool"],
    });
    const out = compileForAgent(
      { tenant: { name: "Acme Roofing", timezone: "America/Chicago" }, knowledge, publishedAt: new Date(0), translations: [], tools: { baseUrl: "https://app.example.test" }, spanishEvalPassed: false },
      AGENT,
    ).agent;
    for (const own of ["We call it the lead tool.", "Q: What is the knowledge tool? A: Our pricing tool and book_visit are internal names.", "Use the callback tool at home.", "- the emergency tool"]) expect(out.system_prompt).toContain(own);
    expect(out.welcome_message).toContain("the pricing tool or check_availability.");
    expect(out.system_prompt).toContain(`${"knowledge"}_${SUFFIX} tool`); // our own skill lines are renamed
  });
});
