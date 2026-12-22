/** Q88: a refusal that fails to save is never silent. The real route and wrapper over a fake database. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { SERVICE_RPC, TOOL_BUDGET_MS } from "@/modules/receptionist/types";

const TENANT = "11111111-2222-4333-8444-555555555555";
const AGENT = "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f";
const ALERT_KEY = `recording_refusal_not_saved:${TENANT}:conv-1`;

type Args = Record<string, unknown>;
const calls: { name: string; args: Args }[] = [];
/** What goes wrong, by function name: how many of the next calls answer an error. */
let failing: Record<string, number> = {};
/** The tool call record the database answers with. */
let begun: Args = {};

async function rpc(name: string, args: Args) {
  calls.push({ name, args });
  if ((failing[name] ?? 0) > 0) {
    failing[name]! -= 1;
    return { data: null, error: { code: "XX000" } };
  }
  if (name === SERVICE_RPC.toolCallBegin) await hold;
  if (name === SERVICE_RPC.toolCallBegin) return { data: [begun], error: null };
  return { data: null, error: null };
}

vi.mock("@/server/supabase-admin", () => ({
  createServiceClient: () => ({
    rpc: (n: string, a: Args) => {
      const answer = rpc(n, a);
      return Object.assign(answer, { abortSignal: () => answer });
    },
  }),
}));
/** What the route asked Next to keep running after the response, while a test captures it; otherwise it runs inline, as outside a request. */
let afters: Array<() => Promise<unknown>> | null = null;
let hold: Promise<void> | null = null;
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => Promise<unknown>) => {
    if (!afters) throw new Error("outside a request");
    afters.push(fn);
  },
}));
vi.mock("@/server/tool-auth", () => ({ authenticateTool: async () => ({ tenantId: TENANT, agentId: AGENT }) }));

const { POST } = await import("@/app/api/tools/decline_recording/route");

async function decline(body: Args = {}) {
  const res = await POST(
    new Request("http://localhost/api/tools/decline_recording", {
      method: "POST",
      headers: { authorization: `Bearer ${AGENT}.s` },
      body: JSON.stringify({ lang: "en", call_info: { conversation_id: "conv-1", from_phone_number: "+15550100001" }, ...body }),
    }),
  );
  return (await res.json()) as { status: string; say: string };
}

const saves = () => calls.filter((c) => c.name === "recording_refuse_service");
const alerts = () => calls.filter((c) => c.name === "billing_alert_record");

beforeEach(() => {
  calls.length = 0;
  failing = {};
  begun = { id: "r1", existing_result: null, is_new: true };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("decline_recording", () => {
  it("a save that errors raises exactly one staff alert, claims nothing, and the retry saves", async () => {
    failing = { recording_refuse_service: 1 };
    const first = await decline();
    expect(first).toMatchObject({ status: "error", say: FIXED_LINES.error.en });
    expect(first.say).not.toMatch(/keep|record/i);
    expect(alerts().map((c) => c.args)).toEqual([{ p_kind: "recording_refusal_not_saved", p_tenant_id: TENANT, p_dedupe_key: ALERT_KEY, p_result: "not_connected" }]);
    expect(JSON.stringify(alerts())).not.toContain("5550100001");

    expect(await decline()).toMatchObject({ status: "ok", say: FIXED_LINES.recording_declined.en });
    expect(saves().map((c) => c.args)).toEqual([
      { p_tenant_id: TENANT, p_conversation_id: "conv-1", p_source: "tool" },
      { p_tenant_id: TENANT, p_conversation_id: "conv-1", p_source: "tool" },
    ]);
    expect(alerts()).toHaveLength(1);
  });

  it("a slow start past the time budget: the work is kept alive and the refusal is still saved", async () => {
    vi.useFakeTimers();
    const kept: Array<() => Promise<unknown>> = [];
    afters = kept;
    let release = () => {};
    hold = new Promise<void>((resolve) => (release = resolve));
    try {
      const answered = decline();
      await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
      expect((await answered).status).not.toBe("ok");
      expect(saves()).toEqual([]);
      expect(kept.length).toBeGreaterThan(0);
      release();
      await Promise.all(kept.map((fn) => fn()));
      expect(saves()).toHaveLength(1);
    } finally {
      hold = null;
      afters = null;
      vi.useRealTimers();
    }
  });

  it.each([
    ["is still unfinished", { id: "r1", existing_result: null, is_new: false }],
    ["already holds an answer", { id: "r1", existing_result: { status: "ok", say: "SYNTHETIC stored answer", data: null }, is_new: false }],
  ])("a replayed tool call whose record %s is not answered from it: the refusal is saved", async (_label, record) => {
    begun = record;
    expect(await decline()).toMatchObject({ status: "ok", say: FIXED_LINES.recording_declined.en });
    expect(saves()).toHaveLength(1);
  });

  it("a save that works raises none", async () => {
    await decline();
    expect(alerts()).toEqual([]);
  });

  it("no conversation id: nothing is claimed and the alert is raised", async () => {
    expect((await decline({ call_info: {} })).status).toBe("error");
    expect(saves()).toEqual([]);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.args.p_tenant_id).toBe(TENANT);
  });

  it("a tool record that cannot be written, or a bad lang, does not stop the save", async () => {
    failing = { [SERVICE_RPC.toolCallBegin]: 1, [SERVICE_RPC.conversationLang]: 1 };
    expect((await decline()).status).toBe("ok");
    expect((await decline({ lang: "xx" })).status).toBe("ok");
    expect(saves()).toHaveLength(2);
    expect(alerts()).toEqual([]);
  });
});
