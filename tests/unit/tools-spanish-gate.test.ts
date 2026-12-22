/** While the Spanish fixed text is unreviewed, no tool answer contains it, in any path. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXED_LINES, SPANISH_REVIEW, spanishCanonical } from "@/modules/receptionist/fixed-lines";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { SERVICE_RPC } from "@/modules/receptionist/types";

const TENANT = "11111111-2222-4333-8444-555555555555";
const AGENT = "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f";

const state: { sticky: boolean; snapshot: unknown; releaseError: boolean; lead: unknown } = {
  sticky: false,
  snapshot: null,
  releaseError: false,
  lead: "lead-1",
};

function chain(result: () => unknown): unknown {
  const p: unknown = new Proxy(() => undefined, {
    get: (_t, prop) => (prop === "maybeSingle" ? () => Promise.resolve(result()) : () => p),
  });
  return p;
}

// The out of service gate has its own tests (service-stop.test.ts); here every business is in service.
vi.mock("@/modules/billing/service-state", () => ({ isInService: async () => true }));
vi.mock("@/server/tool-auth", () => ({ authenticateTool: async () => ({ tenantId: TENANT, agentId: AGENT }) }));
vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({
    rpc: async (name: string) => {
      if (name === SERVICE_RPC.conversationLang) return { data: state.sticky ? "es" : null, error: null };
      if (name === SERVICE_RPC.toolCallBegin) return { data: [{ id: "r1", existing_result: null }], error: null };
      if (name === SERVICE_RPC.leadUpsertForConversation) return { data: state.lead, error: null };
      return { data: null, error: null };
    },
    from: () =>
      chain(() => (state.releaseError ? { data: null, error: { message: "no such column" } } : { data: state.snapshot ? { fixed_lines: state.snapshot } : null, error: null })),
  }),
}));

const { POST: emergency } = await import("@/app/api/tools/emergency/route");
const { POST: knowledge } = await import("@/app/api/tools/knowledge/route");
const { POST: pricing } = await import("@/app/api/tools/pricing/route");
const { POST: lead } = await import("@/app/api/tools/lead/route");
const { POST: callback } = await import("@/app/api/tools/callback/route");

const post = async (handler: (r: Request) => Promise<Response>, body: Record<string, unknown>) => {
  const res = await handler(
    new Request("http://localhost/x", {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT}.s` },
      body: JSON.stringify({ ...body, call_info: { conversation_id: "c1", from_phone_number: "+15550100001" } }),
    }),
  );
  return (await res.json()) as { status: string; say: string; data: Record<string, unknown> | null };
};

const everyEs = Object.values(FIXED_LINES).map((l) => l.es);
const hasDraftEs = (s: string) => everyEs.some((es) => s.includes(es)) || /dólar|abrimos|cerramos/i.test(s);

const saved = { ...SPANISH_REVIEW };
beforeEach(() => {
  Object.assign(state, { sticky: false, snapshot: null, releaseError: false, lead: "lead-1" });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  Object.assign(SPANISH_REVIEW, saved);
  vi.restoreAllMocks();
});
const review = () =>
  Object.assign(SPANISH_REVIEW, { reviewedBy: "Test Person", reviewedAt: "2026-12-12T00:00:00Z", sha256: sha256Hex(spanishCanonical()) });

describe("unreviewed Spanish", () => {
  it("emergency says the English safety line only, for es, missing and bad lang, and sticky", async () => {
    for (const body of [{ kind: "gas", lang: "es" }, { kind: "gas" }, { kind: "gas", lang: "fr" }, { kind: "carbon_monoxide", lang: "es" }]) {
      const r = await post(emergency, body);
      const en = body.kind === "gas" ? FIXED_LINES.safety_gas.en : FIXED_LINES.safety_co.en;
      expect(r.say, JSON.stringify(body)).toBe(en);
      expect(hasDraftEs(r.say)).toBe(false);
    }
    state.sticky = true;
    expect((await post(emergency, { kind: "gas" })).say).toBe(FIXED_LINES.safety_gas.en);
  });

  it("kind other, a missing kind and an unknown kind say the English safety_other line, never Spanish", async () => {
    for (const body of [{ kind: "other", lang: "es" }, { lang: "es" }, { kind: "flood", lang: "es" }, { kind: "other" }, {}]) {
      const r = await post(emergency, body);
      expect(r.say, JSON.stringify(body)).toBe(FIXED_LINES.safety_other.en);
      expect(r.say).not.toBe(FIXED_LINES.fallback.en);
      expect(hasDraftEs(r.say)).toBe(false);
    }
  });

  it("emergency ignores a snapshot's Spanish line", async () => {
    state.snapshot = { lines: { safety_gas: { en: "SNAP EN", es: "SNAP ES" } }, review: { reviewedBy: "Someone", sha256: "ab" } };
    expect((await post(emergency, { kind: "gas", lang: "es" })).say).toBe("SNAP EN");
    expect((await post(emergency, { kind: "gas", lang: "en" })).say).toBe("SNAP EN");
  });

  it("a failed snapshot read still says the constant safety line", async () => {
    state.releaseError = true;
    expect((await post(emergency, { kind: "gas", lang: "en" })).say).toBe(FIXED_LINES.safety_gas.en);
  });

  it("knowledge, hours and pricing in es are unavailable, no_translation, with the English fallback", async () => {
    for (const [h, body] of [
      [knowledge, { topic: "about", lang: "es" }],
      [knowledge, { topic: "hours", question: "Monday", lang: "es" }],
      [pricing, { service_key: "drain", lang: "es" }],
    ] as const) {
      const r = await post(h, body);
      expect(r.status).toBe("unavailable");
      expect(r.data?.reason).toBe("no_translation");
      expect(r.say).toBe(FIXED_LINES.fallback.en);
    }
  });

  it("lead and callback in es write, then answer with the English line", async () => {
    expect((await post(lead, { caller_name: "Pat", lang: "es" })).say).toBe(FIXED_LINES.lead_saved.en);
    expect((await post(callback, { reason: "quote", lang: "es" })).say).toBe(FIXED_LINES.callback_saved.en);
    state.lead = null;
    const need = await post(lead, { caller_name: "Pat", lang: "es" });
    expect(need).toMatchObject({ status: "needs_info", say: FIXED_LINES.need_number.en });
  });
});

describe("reviewed Spanish", () => {
  it("a named reviewer with the matching hash lets es through", async () => {
    review();
    expect((await post(emergency, { kind: "gas", lang: "es" })).say).toBe(FIXED_LINES.safety_gas.es);
    expect((await post(emergency, { kind: "gas" })).say).toBe(`${FIXED_LINES.safety_gas.en} ${FIXED_LINES.safety_gas.es}`);
    expect((await post(lead, { caller_name: "Pat", lang: "es" })).say).toBe(FIXED_LINES.lead_saved.es);
    expect((await post(callback, { reason: "quote", lang: "es" })).say).toBe(FIXED_LINES.callback_saved.es);
  });

  it("kind other with Spanish reviewed: es only when asked, both when no lang", async () => {
    review();
    expect((await post(emergency, { kind: "flood", lang: "es" })).say).toBe(FIXED_LINES.safety_other.es);
    expect((await post(emergency, {})).say).toBe(`${FIXED_LINES.safety_other.en} ${FIXED_LINES.safety_other.es}`);
  });

  it("Spanish is always the reviewed constant, never a snapshot's text, even one labelled with the current hash", async () => {
    review();
    state.snapshot = { lines: { safety_gas: { en: "SNAP EN", es: "SNAP ES" } }, review: { reviewedBy: "Test Person", sha256: SPANISH_REVIEW.sha256 } };
    expect((await post(emergency, { kind: "gas", lang: "es" })).say).toBe(FIXED_LINES.safety_gas.es);
    expect((await post(emergency, { kind: "gas", lang: "en" })).say).toBe("SNAP EN");
  });
});
