import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESERVED_PARAMETER_NAMES, bookingCanonical, bookingToolDefinitions } from "@/modules/receptionist/compile";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { BOOKING_REVIEW } from "@/modules/receptionist/skills";
import { CallInfoSchema, SERVICE_RPC } from "@/modules/receptionist/types";
import { contractFixture } from "../support/contract-fixture";

/** The booking tools against Phonic's published POST tool request shape (tests/fixtures/contracts/phonic/tool-request-post.json). No network. */
const TENANT = "11111111-2222-4333-8444-555555555555";
const AGENT = "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f";

// Every database and RPC call the route makes, so "no write" is checkable.
const rpcs: string[] = [];
const tables: string[] = [];
function chain(result: () => unknown): unknown {
  const p: unknown = new Proxy(() => undefined, {
    get: (_t, prop) => (prop === "maybeSingle" ? () => Promise.resolve(result()) : prop === "then" ? (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res) : () => p),
  });
  return p;
}
// The out of service gate has its own tests (service-stop.test.ts); here every business is in service.
vi.mock("@/modules/billing/service-state", () => ({ isInService: async () => true }));
vi.mock("@/server/tool-auth", () => ({ authenticateTool: async () => ({ tenantId: TENANT, agentId: AGENT }) }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({}) }));
vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({
    rpc: async (name: string) => {
      rpcs.push(name);
      if (name === SERVICE_RPC.toolCallBegin) return { data: [{ id: "r1", existing_result: null, is_new: true }], error: null };
      return { data: null, error: null };
    },
    from: (table: string) => {
      tables.push(table);
      return chain(() => ({ data: table === "tool_calls" ? [] : null, error: null }));
    },
  }),
}));

const { POST: book } = await import("@/app/api/tools/book_visit/route");

const saved = { ...BOOKING_REVIEW };
beforeEach(() => {
  rpcs.length = 0;
  tables.length = 0;
  Object.assign(BOOKING_REVIEW, { approvedBy: "Owner Example", approvedAt: "2026-12-15T00:00:00Z", sha256: sha256Hex(bookingCanonical()) });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  Object.assign(BOOKING_REVIEW, saved);
  vi.restoreAllMocks();
});

const post = async (over: Record<string, unknown>, drop: string[] = []) => {
  const body = { ...contractFixture<Record<string, unknown>>("phonic", "tool-request-post"), ...over };
  for (const k of drop) delete body[k];
  const res = await book(new Request("http://localhost/api/tools/book_visit", { method: "POST", headers: { authorization: `Bearer ${AGENT}.s` }, body: JSON.stringify(body) }));
  return (await res.json()) as { status: string; say: string; data: Record<string, unknown> | null };
};
// Everything but the idempotency record and the language lookup is a write or a read for the booking.
const bookingTouches = () => [...rpcs.filter((n) => n !== SERVICE_RPC.toolCallBegin && n !== SERVICE_RPC.toolCallFinish && n !== SERVICE_RPC.conversationLang), ...tables.filter((t) => t !== "tool_calls")];

describe("Phonic POST tool request (official shape)", () => {
  it("the fixture's call_info parses, and a twilio_call_sid inside it still parses (U5)", () => {
    const body = contractFixture<{ call_info: unknown }>("phonic", "tool-request-post");
    expect(CallInfoSchema.parse(body.call_info)).toMatchObject({ conversation_id: "conv_00000000-0000-4000-8000-000000000045", from_phone_number: "+15550100101" });
    expect(CallInfoSchema.safeParse({ ...(body.call_info as object), twilio_call_sid: "CA00000000000000000000000000000000" }).success).toBe(true);
  });

  it("no booking tool parameter uses a name Phonic reserves", () => {
    expect(bookingToolDefinitions("https://app.example.test").map((t) => t.name)).toEqual(["check_availability", "book_visit", "text_consent"]);
    for (const t of bookingToolDefinitions("https://app.example.test")) {
      for (const p of t.parameters) expect((RESERVED_PARAMETER_NAMES as readonly string[]).includes(p.name), `${t.name}.${p.name}`).toBe(false);
    }
  });
});

describe("book_visit: caller_confirmed must be JSON true (U6)", () => {
  it.each([
    ['the string "true"', { caller_confirmed: "true" }, []],
    ["false", { caller_confirmed: false }, []],
    ["missing", {}, ["caller_confirmed"]],
    ["the number 1", { caller_confirmed: 1 }, []],
  ])("%s: needs_info, nothing read or written", async (_label, over, drop) => {
    const body = await post(over, drop);
    expect(body).toMatchObject({ status: "needs_info", data: { reason: "confirm_first" } });
    expect(bookingTouches()).toEqual([]);
  });

  it("JSON true passes the check and goes on to the offer check (no offer on this call: not_offered)", async () => {
    const body = await post({});
    expect(body).toMatchObject({ status: "needs_info", data: { reason: "not_offered" } });
    expect(tables).toContain("tool_calls");
    expect(rpcs).not.toContain(SERVICE_RPC.appointmentHoldVoice);
    expect(rpcs).not.toContain(SERVICE_RPC.leadUpsertForConversation);
  });

  it("not approved: unavailable and nothing is read or written, even for a good request", async () => {
    Object.assign(BOOKING_REVIEW, saved);
    expect(await post({})).toMatchObject({ status: "unavailable" });
    expect(bookingTouches()).toEqual([]);
  });
});
