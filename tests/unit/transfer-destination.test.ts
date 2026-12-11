import { describe, expect, it } from "vitest";
import { compileAgent, type CompileInput } from "@/modules/receptionist/compile";
import { KnowledgeContentSchema } from "@/modules/receptionist/types";
import { compileTransfer, transferToolConfig, validateTransferDestination } from "@/modules/receptionist/transfer";

const OURS = ["+15125550100", "+15125550101"];
const BUSINESS = ["+15125550199"];

describe("validateTransferDestination", () => {
  it("accepts a fixed E.164 number that is not ours", () => {
    expect(validateTransferDestination("+15125550142", OURS, BUSINESS)).toEqual({ ok: true, e164: "+15125550142" });
  });

  it("a destination equal to any oiee DID (any tenant) or the tenant's forwarded business number is rejected", () => {
    expect(validateTransferDestination("+15125550101", OURS, BUSINESS)).toEqual({ ok: false, reason: "number_unavailable" });
    expect(validateTransferDestination("+15125550199", OURS, BUSINESS)).toEqual({ ok: false, reason: "number_unavailable" });
  });

  it("rejects anything that is not E.164", () => {
    for (const bad of ["", "5125550142", "(512) 555-0142", "+0125550142", "+1512", "+1234567", "+1512555014299999", "sip:a@b.c", "+1512555014x"]) {
      expect(validateTransferDestination(bad, OURS, BUSINESS), bad).toEqual({ ok: false, reason: "not_e164" });
    }
  });
});

describe("transferToolConfig", () => {
  it("compiled transfer tool has a fixed E.164, keep_listening true, use_agent_phone_number true, detect_voicemail true, no keep_retrying", () => {
    const t = transferToolConfig("+15125550142");
    expect(t).toEqual({
      name: "transfer_to_team",
      description: expect.any(String),
      type: "built_in_transfer_to_phone_number",
      execution_mode: "sync",
      phone_number: "+15125550142",
      keep_listening: true,
      use_agent_phone_number: true,
      detect_voicemail: true,
      on_transfer_no_answer: "return_to_assistant",
      require_speech_before_tool_call: true,
      uninterruptible: true,
    });
    expect(JSON.stringify(t)).not.toMatch(/keep_retrying|sip|dtmf|post_transfer_message/);
    expect(t.description).not.toMatch(/warm|connected/i);
    expect(t.description).toMatch(/transfer you/i);
  });

  it("refuses a null or non E.164 destination", () => {
    expect(() => transferToolConfig("")).toThrow();
    expect(() => transferToolConfig(null as unknown as string)).toThrow();
  });
});

describe("compileTransfer and compileAgent", () => {
  it("no destination compiles no tool and no reason", () => {
    expect(compileTransfer({ destination: null, ourNumbers: OURS, tenantPublicNumbers: BUSINESS })).toEqual({ tool: null, rejected: null });
  });

  it("an invalid destination at compile time compiles no tool and records the reason", () => {
    expect(compileTransfer({ destination: "+15125550100", ourNumbers: OURS, tenantPublicNumbers: BUSINESS })).toEqual({
      tool: null,
      rejected: "number_unavailable",
    });
    expect(compileTransfer({ destination: "+15125550199", ourNumbers: OURS, tenantPublicNumbers: BUSINESS }).rejected).toBe("number_unavailable");
  });

  const knowledge = KnowledgeContentSchema.parse({
    companyName: "Example Plumbing",
    greeting: "Thanks for calling.",
    recordingNotice: null,
    about: "",
    services: [],
    serviceArea: { summary: "", zips: [] },
    faqs: [],
    policies: [],
    emergency: { script: "", escalateTo: "callback" },
    neverSay: [],
  });
  const base = (transfer?: CompileInput["transfer"]): CompileInput => ({
    tenant: { name: "Example Plumbing", timezone: "America/Chicago" },
    knowledge,
    publishedAt: "2026-12-01T10:00:00Z",
    translations: [],
    tools: { baseUrl: "https://app.example.test" },
    spanishEvalPassed: false,
    ...(transfer ? { transfer } : {}),
  });

  it("compileAgent adds the transfer tool only for a valid destination and leaves the webhook tools alone", () => {
    const ok = compileAgent(base({ destination: "+15125550142", ourNumbers: OURS, tenantPublicNumbers: BUSINESS }));
    expect(ok.transfer?.tool?.phone_number).toBe("+15125550142");
    expect(ok.tools.map((t) => t.name)).toEqual(["knowledge", "pricing", "lead", "callback", "emergency"]);
    const bad = compileAgent(base({ destination: "+15125550199", ourNumbers: OURS, tenantPublicNumbers: BUSINESS }));
    expect(bad.transfer).toEqual({ tool: null, rejected: "number_unavailable" });
    expect("transfer" in compileAgent(base())).toBe(false);
  });
});
