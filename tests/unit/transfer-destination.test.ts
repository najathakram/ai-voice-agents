import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { compileAgent, type CompileInput } from "@/modules/receptionist/compile";
import { KnowledgeContentSchema } from "@/modules/receptionist/types";
import { compileTransfer, transferToolConfig, validateTransferDestination } from "@/modules/receptionist/transfer";

// Q179: the Turn off action against a fake member client; RLS and the real function are in the integration and pgTAP tests.
const db = vi.hoisted(() => ({ role: "owner", rpc: vi.fn<(name: string, args: unknown) => Promise<{ error: null }>>(async () => ({ error: null })) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: "row-1", label: "Office", phone_e164: "+15125550142" }, error: null }) };
    return { from: () => q, rpc: db.rpc };
  },
}));
vi.mock("@/modules/tenancy/context", () => {
  class AuthorizationError extends Error {
    reason = "forbidden";
  }
  return {
    AuthorizationError,
    requireRole: async (roles: string[]) => {
      if (!roles.includes(db.role)) throw new AuthorizationError();
      return { userId: "u", active: { tenantId: "mine", tenant: { name: "Example Plumbing", timezone: "America/Chicago" } } };
    },
  };
});
const { turnOffTransfer } = await import("@/modules/receptionist/agent-actions");
const { ReceptionistScreen } = await import("@/components/settings/receptionist/receptionist-screen");

describe("turnOffTransfer", () => {
  beforeEach(() => {
    db.role = "owner";
    db.rpc.mockClear();
  });
  const off = (expectedPhone: string) => turnOffTransfer({ tenantId: "mine", expectedPhone });

  it("an owner switches off the saved row of their own business", async () => {
    expect(await off("+15125550142")).toEqual({ ok: true });
    expect(db.rpc.mock.calls).toEqual([["transfer_destination_set_active", { p_tenant_id: "mine", p_id: "row-1", p_active: false }]]);
  });

  it("a manager is refused and nothing is written", async () => {
    db.role = "manager";
    expect(await off("+15125550142")).toEqual({ ok: false, code: "forbidden" });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("a page showing another number than the saved one is stale, and a missing number is invalid", async () => {
    expect(await off("+15125550143")).toEqual({ ok: false, code: "stale" });
    expect(await turnOffTransfer({ tenantId: "mine" } as never)).toEqual({ ok: false, code: "invalid" });
    expect(db.rpc).not.toHaveBeenCalled();
  });
});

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

  const withEmergency = (escalateTo: "callback" | "transfer"): CompileInput => ({ ...base(), knowledge: { ...knowledge, emergency: { script: "", escalateTo } } });
  const GOOD = { destination: "+15125550142", ourNumbers: OURS, tenantPublicNumbers: BUSINESS };
  const hasTransfer = (r: ReturnType<typeof compileAgent>) => r.tools.some((t) => t.name === "transfer_to_team") || r.agent.tools.includes("transfer_to_team");
  const mentions = (r: ReturnType<typeof compileAgent>) => /transfer_to_team|connecting them to the team/.test(r.agent.system_prompt);

  it("compileAgent reports the destination but adds no tool and no prompt line unless emergencies are set to transfer", () => {
    const ok = compileAgent({ ...base(GOOD) });
    expect(ok.transfer?.tool?.phone_number).toBe("+15125550142");
    expect(ok.tools.map((t) => t.name)).toEqual(["knowledge", "pricing", "lead", "callback", "emergency", "decline_recording"]);
    expect(hasTransfer(ok) || mentions(ok)).toBe(false);
    const bad = compileAgent(base({ destination: "+15125550199", ourNumbers: OURS, tenantPublicNumbers: BUSINESS }));
    expect(bad.transfer).toEqual({ tool: null, rejected: "number_unavailable" });
    expect("transfer" in compileAgent(base())).toBe(false);
  });

  it("no destination: no tool and no prompt line, even with emergencies set to transfer", () => {
    for (const input of [withEmergency("transfer"), { ...withEmergency("transfer"), transfer: { destination: null, ourNumbers: OURS, tenantPublicNumbers: BUSINESS } }]) {
      const r = compileAgent(input);
      expect(hasTransfer(r) || mentions(r)).toBe(false);
    }
  });

  it("a destination with emergencies set to callback: no tool and no prompt line", () => {
    const r = compileAgent({ ...withEmergency("callback"), transfer: GOOD });
    expect(hasTransfer(r) || mentions(r)).toBe(false);
  });

  it("our own number as the destination: no tool and no prompt line", () => {
    const r = compileAgent({ ...withEmergency("transfer"), transfer: { ...GOOD, destination: "+15125550101" } });
    expect(r.transfer).toEqual({ tool: null, rejected: "number_unavailable" });
    expect(hasTransfer(r) || mentions(r)).toBe(false);
  });

  it("a destination with emergencies set to transfer: the tool is last, listed on the agent, and both prompt lines name it", () => {
    const r = compileAgent({ ...withEmergency("transfer"), transfer: GOOD });
    expect(r.tools.at(-1)).toEqual(transferToolConfig("+15125550142"));
    expect(r.agent.tools).toEqual(["knowledge", "pricing", "lead", "callback", "emergency", "decline_recording", "transfer_to_team"]);
    const prompt = r.agent.system_prompt;
    // Q147a: only an urgent problem with nobody in danger is connected.
    expect(prompt).toContain("nobody is in danger");
    expect(prompt).toContain("Then tell the caller you are connecting them to the team, then use transfer_to_team. If nobody answers, use the callback tool");
    expect(prompt).not.toContain("After the safety line, tell the caller you are connecting");
    expect(prompt).toContain("When a caller asks for a person and nobody is in danger, tell them you are connecting them to the team, then use transfer_to_team. If nobody answers, offer a callback.");
    expect(prompt).not.toContain("ask whether the caller wants someone to call them back");
    expect(prompt).not.toContain("+15125550142"); // the number lives in the tool, never in the prompt
  });

  it("the same input compiles to the same bytes", () => {
    const input = { ...withEmergency("transfer"), transfer: GOOD };
    expect(JSON.stringify(compileAgent(input))).toBe(JSON.stringify(compileAgent(input)));
  });
});

describe("Q179: the Transfer card", () => {
  const office = { id: "d1", label: "Office", phone: "+15125550142" };
  const html = (transfer: typeof office | null, live: string | null) => {
    const publish = { missing: null, unfinished: null, live: { version: 1, publishedAt: "2026-12-25T00:00:00Z" }, hasChanges: true, hasKnowledge: true, canRollBack: false, transfer: { live, next: null, changed: live !== null, why: "no_number" } };
    const page = renderToStaticMarkup(createElement(ReceptionistScreen, { isOwner: true, faqs: [], hasDraft: false, isLive: true, knowledgeReadable: true, wording: null, opening: null, prices: [], transfer, today: "2026-12-25", publish, timezone: "UTC", revision: 1, draftId: null, baseId: null } as never));
    return page.slice(page.indexOf('data-testid="transfer-section"'), page.indexOf("</section>", page.indexOf('data-testid="transfer-section"')));
  };

  it("switched off but not published: the card says callers are still put through; never published with it: it does not", () => {
    expect(html(null, "Office")).toContain("Calls still transfer to Office until you publish.");
    expect(html(null, null)).not.toContain("still transfer");
  });

  it("offers Turn off only while a number is on", () => {
    expect(html(office, "Office")).toContain("Turn off</button>");
    expect(html(null, "Office")).not.toContain("Turn off</button>");
  });
});
