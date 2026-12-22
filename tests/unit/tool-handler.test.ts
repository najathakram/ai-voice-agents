import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { SERVICE_RPC, TOOL_BUDGET_MS } from "@/modules/receptionist/types";

const TENANT = "11111111-2222-4333-8444-555555555555";
const AGENT = "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f";

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
const state: { rpc: Rpc; auth: () => Promise<{ tenantId: string; agentId: string } | null> } = {
  rpc: async () => ({ data: null, error: null }),
  auth: async () => ({ tenantId: TENANT, agentId: AGENT }),
};

vi.mock("@/server/supabase-admin", () => ({ createServiceClient: () => ({ rpc: (n: string, a: Record<string, unknown>) => state.rpc(n, a) }) }));
vi.mock("@/server/tool-auth", () => ({ authenticateTool: () => state.auth() }));
vi.mock("next/server", async (original) => {
  const real = await original<typeof import("next/server")>();
  return { ...real, after: vi.fn(real.after) };
});
const { after } = await import("next/server");

const { toolRoute } = await import("@/server/tool-handler");

const request = (body: Record<string, unknown> = {}) =>
  new Request("http://localhost/api/tools/x", {
    method: "POST",
    headers: { authorization: `Bearer ${AGENT}.s` },
    body: JSON.stringify({ lang: "en", ...body, call_info: { conversation_id: "conv-1", from_phone_number: "+15550100001" } }),
  });
const readBody = async (r: Response) => (await r.json()) as { status: string; say: string; data: Record<string, unknown> | null };

const Params = z.object({ kind: z.string().optional() });
const SAFE = "SAFETY LINE";

/** Calls recorded by name, with a begin that answers as given. */
function fakeDb(begin: { id: string; existing_result: unknown; created?: boolean } | null) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  state.rpc = async (name, args) => {
    calls.push({ name, args });
    if (name === SERVICE_RPC.conversationLang) return { data: null, error: null };
    if (name === SERVICE_RPC.toolCallBegin) return { data: begin ? [begin] : [], error: null };
    return { data: null, error: null };
  };
  return calls;
}

beforeEach(() => {
  state.auth = async () => ({ tenantId: TENANT, agentId: AGENT });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(after).mockReset();
});

describe("toolRoute: time budget", () => {
  it("a run that never finishes answers pending inside the budget", async () => {
    vi.useFakeTimers();
    fakeDb({ id: "r1", existing_result: null });
    const run = vi.fn(() => new Promise<never>(() => undefined));
    const post = toolRoute({ tool: "pricing", schema: Params, run });
    const pending = post(request());
    await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
    const body = await readBody(await pending);
    expect(body.status).toBe("pending");
    expect(body.say).toBe(FIXED_LINES.fallback.en);
  });

  it("the budget covers auth: a stuck credential lookup still answers", async () => {
    vi.useFakeTimers();
    state.auth = () => new Promise<never>(() => undefined);
    const post = toolRoute({ tool: "pricing", schema: Params, run: async () => ({ status: "ok", say: "x" }) });
    const pending = post(request());
    await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
    expect((await readBody(await pending)).status).toBe("pending");
  });

  it("the budget covers the idempotency record: a stuck begin still answers", async () => {
    vi.useFakeTimers();
    state.rpc = (name) => (name === SERVICE_RPC.toolCallBegin ? new Promise<never>(() => undefined) : Promise.resolve({ data: null, error: null }));
    const post = toolRoute({ tool: "pricing", schema: Params, run: async () => ({ status: "ok", say: "x" }) });
    const pending = post(request());
    await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
    expect((await readBody(await pending)).status).toBe("pending");
  });

  it("a safety tool says the safety line on a timeout, never the error line", async () => {
    vi.useFakeTimers();
    fakeDb({ id: "r1", existing_result: null });
    const post = toolRoute({ tool: "emergency", schema: Params, safetyAnswer: () => SAFE, run: () => new Promise<never>(() => undefined) });
    const pending = post(request());
    await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
    const body = await readBody(await pending);
    expect(body).toMatchObject({ status: "ok", say: SAFE });
  });
});

describe("toolRoute: work that outlives the answer", () => {
  it("a slow key check still leaves the work registered, run once and finished once", async () => {
    vi.useFakeTimers();
    const calls = fakeDb({ id: "r1", existing_result: null });
    let signIn!: () => void;
    state.auth = () => new Promise((resolve) => (signIn = () => resolve({ tenantId: TENANT, agentId: AGENT })));
    const registered: Array<() => unknown> = [];
    vi.mocked(after).mockImplementation((task) => void registered.push(task as () => unknown));
    const run = vi.fn(async () => ({ status: "ok" as const, say: "saved" }));
    const pending = toolRoute({ tool: "callback", schema: Params, run })(request());
    await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
    expect((await readBody(await pending)).status).toBe("pending");
    expect(registered).toHaveLength(1); // registered before the key check answered

    signIn();
    for (let i = 0; i < registered.length; i += 1) await registered[i]!(); // as after() does, including ones added on the way
    expect(run).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.name === SERVICE_RPC.toolCallFinish)).toHaveLength(1);
  });
});

describe("toolRoute: safety tool failures", () => {
  it("says the safety line when the run throws, the begin fails, or the credential lookup fails", async () => {
    const post = toolRoute({
      tool: "emergency",
      schema: Params,
      safetyAnswer: () => SAFE,
      run: async () => {
        throw new Error("boom");
      },
    });
    fakeDb({ id: "r1", existing_result: null });
    expect((await readBody(await post(request()))).say).toBe(SAFE);

    state.rpc = async (name) => (name === SERVICE_RPC.toolCallBegin ? { data: null, error: { message: "down" } } : { data: null, error: null });
    expect((await readBody(await post(request()))).say).toBe(SAFE);

    state.auth = async () => {
      throw new Error("credential_lookup_failed");
    };
    expect((await readBody(await post(request()))).say).toBe(SAFE);
  });

  it("a timeout in auth still knows the kind from the body, read before auth", async () => {
    vi.useFakeTimers();
    state.auth = () => new Promise<never>(() => undefined);
    const post = toolRoute({ tool: "emergency", schema: Params, safetyAnswer: (b) => `SAFE:${String(b.kind)}`, run: async () => ({ status: "ok", say: "x" }) });
    const pending = post(request({ kind: "gas" }));
    await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
    expect((await readBody(await pending)).say).toBe("SAFE:gas");
  });

  it("an unauthenticated safety call is still 401", async () => {
    state.auth = async () => null;
    const post = toolRoute({ tool: "emergency", schema: Params, safetyAnswer: () => SAFE, run: async () => ({ status: "ok", say: "x" }) });
    const res = await post(request());
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
  });

  it("does not take the stored or pending shortcuts", async () => {
    const run = vi.fn(async () => ({ status: "ok" as const, say: "LIVE" }));
    const post = toolRoute({ tool: "emergency", schema: Params, safetyAnswer: () => SAFE, run });
    fakeDb({ id: "r1", existing_result: { status: "ok", say: "OLD", data: null } });
    expect((await readBody(await post(request()))).say).toBe("LIVE");
    fakeDb({ id: "r1", existing_result: null, created: false });
    expect((await readBody(await post(request()))).say).toBe("LIVE");
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("toolRoute: idempotency", () => {
  it("a begun but unfinished call is pending and the work does not run", async () => {
    const calls = fakeDb({ id: "r1", existing_result: null, created: false });
    const run = vi.fn(async () => ({ status: "ok" as const, say: "x" }));
    const body = await readBody(await toolRoute({ tool: "lead", schema: Params, run })(request()));
    expect(body.status).toBe("pending");
    expect(run).not.toHaveBeenCalled();
    expect(calls.some((c) => c.name === SERVICE_RPC.toolCallFinish)).toBe(false);
  });

  it("a stored answer is returned as it was, without running again", async () => {
    fakeDb({ id: "r1", existing_result: { status: "ok", say: "stored", data: null } });
    const run = vi.fn(async () => ({ status: "ok" as const, say: "new" }));
    const body = await readBody(await toolRoute({ tool: "lead", schema: Params, run })(request()));
    expect(body.say).toBe("stored");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("toolRoute: recorded reason", () => {
  const finishArgs = (calls: { name: string; args: Record<string, unknown> }[]) =>
    calls.find((c) => c.name === SERVICE_RPC.toolCallFinish)!.args;

  it("lang_missing never overwrites the real reason", async () => {
    const calls = fakeDb({ id: "r1", existing_result: null });
    const post = toolRoute({ tool: "pricing", schema: Params, run: async () => ({ status: "unavailable", reason: "no_rule", say: "x" }) });
    const body = await readBody(await post(request({ lang: undefined })));
    expect(finishArgs(calls).p_reason).toBe("no_rule");
    expect(body.data).toMatchObject({ reason: "no_rule", lang_missing: true });
    expect(finishArgs(calls).p_result).toMatchObject({ data: { reason: "no_rule", lang_missing: true } });
  });

  it("lang_missing is the reason when there is no other", async () => {
    const calls = fakeDb({ id: "r1", existing_result: null });
    const post = toolRoute({ tool: "pricing", schema: Params, run: async () => ({ status: "ok", say: "x" }) });
    await post(request({ lang: undefined }));
    expect(finishArgs(calls).p_reason).toBe("lang_missing");
  });
});

describe("toolRoute: pendingLine (Q45)", () => {
  it("a slow run with pendingLine answers pending with that line at the budget", async () => {
    vi.useFakeTimers();
    fakeDb({ id: "r1", existing_result: null });
    const post = toolRoute({ tool: "book_visit", schema: Params, pendingLine: "booking_pending", run: () => new Promise<never>(() => undefined) });
    const pending = post(request());
    await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
    expect(await readBody(await pending)).toMatchObject({ status: "pending", say: FIXED_LINES.booking_pending.en });
  });

  it("a begun but unfinished call says the same line, and the work does not run again", async () => {
    fakeDb({ id: "r1", existing_result: null, created: false });
    const run = vi.fn(async () => ({ status: "ok" as const, say: "x" }));
    const body = await readBody(await toolRoute({ tool: "book_visit", schema: Params, pendingLine: "booking_pending", run })(request()));
    expect(body).toMatchObject({ status: "pending", say: FIXED_LINES.booking_pending.en });
    expect(run).not.toHaveBeenCalled();
  });

  it("a stored answer that is not an envelope also gets the pending line", async () => {
    fakeDb({ id: "r1", existing_result: { not: "an envelope" } });
    const body = await readBody(await toolRoute({ tool: "book_visit", schema: Params, pendingLine: "booking_pending", run: async () => ({ status: "ok", say: "x" }) })(request()));
    expect(body.say).toBe(FIXED_LINES.booking_pending.en);
  });

  it("without pendingLine a cut-off or repeated call is pending with the neutral line, never the error line (F7)", async () => {
    vi.useFakeTimers();
    fakeDb({ id: "r1", existing_result: null });
    const post = toolRoute({ tool: "lead", schema: Params, run: () => new Promise<never>(() => undefined) });
    const pending = post(request());
    await vi.advanceTimersByTimeAsync(TOOL_BUDGET_MS + 10);
    expect(await readBody(await pending)).toMatchObject({ status: "pending", say: FIXED_LINES.fallback.en });
    vi.useRealTimers();
    fakeDb({ id: "r1", existing_result: null, created: false });
    expect((await readBody(await toolRoute({ tool: "lead", schema: Params, run: async () => ({ status: "ok", say: "x" }) })(request()))).say).toBe(FIXED_LINES.fallback.en);
    // A finished first call is returned as it was: the caller hears the success, not a pending line.
    fakeDb({ id: "r1", existing_result: { status: "ok", say: "saved", data: null } });
    expect(await readBody(await toolRoute({ tool: "lead", schema: Params, run: async () => ({ status: "error", say: "x" }) })(request()))).toMatchObject({ status: "ok", say: "saved" });
  });
});

describe("toolRoute: enabled gate (Q45)", () => {
  it("a switched-off tool answers unavailable with the fallback line before any database call; on, it runs", async () => {
    const calls = fakeDb({ id: "r1", existing_result: null });
    const run = vi.fn(async () => ({ status: "ok" as const, say: "x" }));
    const body = await readBody(await toolRoute({ tool: "book_visit", schema: Params, enabled: () => false, run })(request()));
    expect(body).toMatchObject({ status: "unavailable", say: FIXED_LINES.fallback.en });
    expect(run).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect((await readBody(await toolRoute({ tool: "book_visit", schema: Params, enabled: () => true, run })(request()))).status).toBe("ok");
  });
});
