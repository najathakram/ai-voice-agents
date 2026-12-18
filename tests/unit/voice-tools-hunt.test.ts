/** Voice tool fixes: caller identity in callback (F1, L-081), honest "already booked" (F4). Synthetic fixtures only. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { SERVICE_RPC } from "@/modules/receptionist/types";

const TENANT = "11111111-2222-4333-8444-555555555555";
const AGENT = "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f";
const CALLER = "+15550100001";

const rpcs: { name: string; args: Record<string, unknown> }[] = [];
vi.mock("@/server/tool-auth", () => ({ authenticateTool: async () => ({ tenantId: TENANT, agentId: AGENT }) }));
vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcs.push({ name, args });
      if (name === SERVICE_RPC.toolCallBegin) return { data: [{ id: "r1", existing_result: null }], error: null };
      if (name === SERVICE_RPC.leadUpsertForConversation) return { data: "lead-1", error: null };
      return { data: null, error: null };
    },
  }),
}));

const { POST: callback } = await import("@/app/api/tools/callback/route");

const post = async (body: Record<string, unknown>, from: string | null) => {
  const res = await callback(
    new Request("http://localhost/x", {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT}.s` },
      body: JSON.stringify({ lang: "en", ...body, call_info: { conversation_id: "c1", ...(from ? { from_phone_number: from } : {}) } }),
    }),
  );
  return (await res.json()) as { status: string; say: string };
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

  it("no spoken number: the caller id is both the customer and the callback number", async () => {
    await post({ reason: "quote" }, CALLER);
    expect(named(SERVICE_RPC.leadUpsertForConversation)[0]!.args).toMatchObject({ p_caller_e164: CALLER, p_fields: { callback_e164: CALLER } });
  });

  it("caller id withheld: the spoken number stands in, as before (no job made by the route)", async () => {
    const r = await post({ reason: "quote", callback_number: "(555) 010-0098" }, null);
    expect(r.status).toBe("ok");
    expect(named(SERVICE_RPC.leadUpsertForConversation)).toHaveLength(0);
    expect(named(SERVICE_RPC.callbackRequest)[0]!.args).toMatchObject({ p_callback_e164: "+15550100098" });
  });

  it("caller id withheld and no number: asks for one and writes nothing", async () => {
    expect(await post({ reason: "quote" }, null)).toMatchObject({ status: "needs_info", say: FIXED_LINES.need_number.en });
    expect(named(SERVICE_RPC.callbackRequest)).toHaveLength(0);
    expect(named(SERVICE_RPC.leadUpsertForConversation)).toHaveLength(0);
  });
});
