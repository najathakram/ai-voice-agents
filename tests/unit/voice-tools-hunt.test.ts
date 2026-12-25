/** Voice tool fixes: caller identity in callback (F1, L-081), size bands in the pricing route (F8). Synthetic fixtures only. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { SERVICE_RPC } from "@/modules/receptionist/types";

const TENANT = "11111111-2222-4333-8444-555555555555";
const AGENT = "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f";
const CALLER = "+15550100001";

const rule = (id: string, cents: number, min: number, max: number, from: string) => ({
  id, service_key: "install", label: "Install", label_es: null, unit: "job", min_cents: cents, max_cents: cents,
  min_quantity: min, max_quantity: max, assumptions: null, assumptions_es: null, valid_from: from, valid_to: null, status: "approved",
});
const rules = [rule("t1", 10000, 1, 10, "2020-01-01"), rule("t2", 8000, 11, 50, "2020-06-01")];
// A query chain: every builder call returns it; awaiting it gives the rules, maybeSingle gives the tenant.
function chain(): unknown {
  const p: unknown = new Proxy(() => undefined, {
    get: (_t, prop) => {
      if (prop === "maybeSingle") return () => Promise.resolve({ data: { timezone: "America/New_York" }, error: null });
      if (prop === "then") return (ok: (v: unknown) => void) => ok({ data: rules, error: null });
      return () => p;
    },
  });
  return p;
}

const rpcs: { name: string; args: Record<string, unknown> }[] = [];
vi.mock("@/server/tool-auth", () => ({ authenticateTool: async () => ({ tenantId: TENANT, agentId: AGENT }) }));
vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({
    from: () => chain(),
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcs.push({ name, args });
      if (name === SERVICE_RPC.toolCallBegin) return { data: [{ id: "r1", existing_result: null }], error: null };
      if (name === SERVICE_RPC.leadUpsertForConversation) return { data: "lead-1", error: null };
      return { data: null, error: null };
    },
  }),
}));

const { POST: callback } = await import("@/app/api/tools/callback/route");
const { POST: pricing } = await import("@/app/api/tools/pricing/route");

const post = async (body: Record<string, unknown>, from: string | null, route = callback) => {
  const res = await route(
    new Request("http://localhost/x", {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT}.s` },
      body: JSON.stringify({ lang: "en", ...body, call_info: { conversation_id: "c1", ...(from ? { from_phone_number: from } : {}) } }),
    }),
  );
  return (await res.json()) as { status: string; say: string; data: Record<string, unknown> | null };
};
const named = (n: string) => rpcs.filter((r) => r.name === n);

beforeEach(() => {
  rpcs.length = 0;
});

describe("F1 callback tool: the customer comes from the caller id", () => {
  it("a spoken number is only the callback number: the job is made on the caller id first", async () => {
    const r = await post({ reason: "quote", callback_number: "(555) 010-0098" }, CALLER);
    expect(r.status).toBe("ok");
    const names = rpcs.map((x) => x.name);
    expect(names.indexOf(SERVICE_RPC.leadUpsertForConversation)).toBeGreaterThan(-1);
    expect(names.indexOf(SERVICE_RPC.leadUpsertForConversation)).toBeLessThan(names.indexOf(SERVICE_RPC.callbackRequest));
    expect(named(SERVICE_RPC.leadUpsertForConversation)[0]!.args).toMatchObject({ p_caller_e164: CALLER, p_fields: { callback_e164: "+15550100098" } });
    expect(named(SERVICE_RPC.callbackRequest)[0]!.args).toMatchObject({ p_callback_e164: "+15550100098" });
  });

  it("no spoken number: the customer comes from the caller id, and the request row is given no number (Q148)", async () => {
    await post({ reason: "quote" }, CALLER);
    expect(named(SERVICE_RPC.leadUpsertForConversation)[0]!.args).toMatchObject({ p_caller_e164: CALLER, p_fields: { callback_e164: CALLER } });
    expect(named(SERVICE_RPC.callbackRequest)[0]!.args).toMatchObject({ p_callback_e164: null });
  });

  it("a later request without a number sends none, so the database keeps the one asked for; a new number is sent (Q148)", async () => {
    await post({ reason: "quote", callback_number: "(555) 010-0098" }, CALLER);
    await post({ reason: "quote", best_time: "after 4" }, CALLER);
    await post({ reason: "quote", callback_number: "(555) 010-0097" }, CALLER);
    expect(named(SERVICE_RPC.callbackRequest).map((r) => r.args.p_callback_e164)).toEqual(["+15550100098", null, "+15550100097"]);
  });

  it("caller id withheld: the spoken number stands in, as before (no job made by the route)", async () => {
    const r = await post({ reason: "quote", callback_number: "(555) 010-0098" }, null);
    expect(r.status).toBe("ok");
    expect(named(SERVICE_RPC.leadUpsertForConversation)).toHaveLength(0);
    expect(named(SERVICE_RPC.callbackRequest)[0]!.args).toMatchObject({ p_callback_e164: "+15550100098" });
  });

  it("Q174: a name is saved with the job; without one, no name is sent, so a saved name stays", async () => {
    await post({ reason: "quote", caller_name: "Test Caller" }, CALLER);
    await post({ reason: "quote", caller_name: "", best_time: "after 4" }, CALLER);
    const [named_, unnamed] = named(SERVICE_RPC.leadUpsertForConversation).map((r) => r.args.p_fields);
    expect(named_).toEqual({ name: "Test Caller", callback_e164: CALLER });
    expect(unnamed).toEqual({ callback_e164: CALLER });
  });

  it("Q174: caller id withheld: the name goes to the job of the spoken number", async () => {
    await post({ reason: "quote", caller_name: "Test Caller", callback_number: "(555) 010-0098" }, null);
    expect(named(SERVICE_RPC.leadUpsertForConversation)[0]!.args).toMatchObject({
      p_caller_e164: null, p_fields: { name: "Test Caller", callback_e164: "+15550100098" },
    });
  });

  it("caller id withheld and no number: asks for one and writes nothing", async () => {
    expect(await post({ reason: "quote" }, null)).toMatchObject({ status: "needs_info", say: FIXED_LINES.need_number.en });
    expect(named(SERVICE_RPC.callbackRequest)).toHaveLength(0);
    expect(named(SERVICE_RPC.leadUpsertForConversation)).toHaveLength(0);
  });
});

describe("Q175 pricing route: the answer names the service it priced", () => {
  it("a range and a single price both start with the matched label", async () => {
    const one = await post({ service_key: "install", quantity: 5 }, CALLER, pricing);
    expect(one.say).toBe("For Install, it's 100 dollars per job.");
    rules[0]!.max_cents = 20000;
    const range = await post({ service_key: "install", quantity: 5 }, CALLER, pricing);
    rules[0]!.max_cents = 10000;
    expect(range.say).toBe("For Install, it's 100 to 200 dollars per job.");
  });
});

describe("F8 pricing route: size bands without a quantity", () => {
  it("no quantity: no figure, needs_info with the quantity hint; a quantity gets its own band's price", async () => {
    const none = await post({ service_key: "Install" }, CALLER, pricing);
    expect(none).toMatchObject({ status: "unavailable", say: FIXED_LINES.price_estimator.en, data: { reason: "needs_info", needs: "quantity" } });
    const some = await post({ service_key: "Install", quantity: 20 }, CALLER, pricing);
    expect(some.status).toBe("ok");
    expect(some.say).toContain("80");
  });
});
