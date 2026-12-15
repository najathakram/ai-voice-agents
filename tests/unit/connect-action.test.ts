import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  access: "ok" as string,
  connectDeps: vi.fn(),
  loadConnectState: vi.fn(),
  runConnect: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: "00000000-0000-4000-8000-0000000000dd" } } }) } }) }));
vi.mock("@/modules/platform/context", () => ({ loadAdminState: async () => ({ access: h.access }) }));
vi.mock("@/modules/team/send", () => ({ sendInvitationEmail: vi.fn() }));
vi.mock("@/server/config", () => ({ getConfig: async () => ({}) }));
vi.mock("@/server/env", () => ({ serverEnv: () => ({}) }));
vi.mock("@/modules/platform/keys", () => ({ keyRootValid: () => true }));
vi.mock("@/modules/platform/secret-tests", () => ({ runProviderTest: vi.fn() }));
vi.mock("@/modules/platform/secrets", () => ({ saveSecret: vi.fn() }));
vi.mock("@/modules/platform/queries", () => ({ loadTenant: vi.fn() }));
vi.mock("@/modules/receptionist/connect-server", () => ({ connectDeps: h.connectDeps, loadConnectState: h.loadConnectState }));
vi.mock("@/modules/receptionist/connect", () => ({ connectAgent: h.runConnect }));

const { connectAgent, repairConnection } = await import("@/modules/platform/actions");
const { CONNECT_MESSAGES, confirmOutcome, connectMessage } = await import("@/modules/receptionist/connect-model");

const TENANT = "00000000-0000-4000-8000-000000000051";

beforeEach(() => {
  h.access = "ok";
  h.connectDeps.mockReset().mockResolvedValue({ deps: true });
  h.loadConnectState.mockReset().mockResolvedValue({ key: true, agent: { status: "active", published: false, credential: false }, number: "+15125550177" });
  h.runConnect.mockReset().mockResolvedValue({ ok: true, value: { state: "connected", agentId: "a" } });
});

describe("the connect and repair actions", () => {
  it("refuse and never build their dependencies when the admin check is not ok", async () => {
    for (const access of ["denied", "needs_code", "anything-else"]) {
      h.access = access;
      expect(await connectAgent(TENANT, "+15125550177")).toEqual({ ok: false, message: CONNECT_MESSAGES.forbidden });
      expect(await repairConnection(TENANT)).toEqual({ ok: false, message: CONNECT_MESSAGES.forbidden });
    }
    expect(h.connectDeps).not.toHaveBeenCalled();
    expect(h.loadConnectState).not.toHaveBeenCalled();
    expect(h.runConnect).not.toHaveBeenCalled();
  });

  it("a bad id or a long number is refused before anything else", async () => {
    expect(await connectAgent("not-a-uuid", "+15125550177")).toEqual({ ok: false, message: CONNECT_MESSAGES.failed });
    expect(await connectAgent(TENANT, "+".padEnd(41, "1"))).toEqual({ ok: false, message: CONNECT_MESSAGES.failed });
    expect(h.connectDeps).not.toHaveBeenCalled();
  });

  it("connect passes the trimmed number and answers with the state; a failure says whether anything changed", async () => {
    expect(await connectAgent(TENANT, " +15125550177 ")).toEqual({ ok: true, state: "connected" });
    expect(h.runConnect).toHaveBeenCalledWith({ deps: true }, TENANT, "+15125550177", { repair: false });
    h.runConnect.mockResolvedValue({ ok: false, reason: "phonic_unavailable", changed: true });
    const half = await connectAgent(TENANT, "+15125550177");
    expect(half).toEqual({ ok: false, message: connectMessage("phonic_unavailable", true) });
    expect(half.ok === false && half.message).toContain("did not finish");
    h.runConnect.mockResolvedValue({ ok: false, reason: "number_unavailable", changed: false });
    const clean = await connectAgent(TENANT, "+15125550177");
    expect(clean.ok === false && clean.message).toContain("Nothing was changed.");
  });

  it("repair passes no number (the number is read after the lease, inside connect) and never reads the state itself", async () => {
    h.runConnect.mockResolvedValue({ ok: true, value: { state: "repaired", agentId: "a" } });
    expect(await repairConnection(TENANT)).toEqual({ ok: true, state: "repaired" });
    expect(h.runConnect).toHaveBeenCalledWith({ deps: true }, TENANT, null, { repair: true });
    expect(h.loadConnectState).not.toHaveBeenCalled();
    h.runConnect.mockResolvedValue({ ok: false, reason: "no_number", changed: false });
    expect(await repairConnection(TENANT)).toEqual({ ok: false, message: connectMessage("no_number", false) });
  });

  it("wording: a failed number write says publishing is not affected, a later failure says it stays off, a late attempt is not 'someone else'", () => {
    expect(connectMessage("phonic_unavailable", true, true)).not.toMatch(/publishing stays off/);
    expect(connectMessage("phonic_unavailable", true, true)).toContain("Publishing is not affected.");
    expect(connectMessage("phonic_unavailable", true)).toContain("publishing stays off");
    expect(connectMessage("phonic_unavailable", false, true)).toContain("Nothing was changed.");
    expect(connectMessage("timed_out", true)).toContain("took too long");
    expect(connectMessage("timed_out", true)).not.toMatch(/Someone else/);
    expect(connectMessage("in_progress", false)).toContain("Someone else is connecting");
    // invalid_number keeps its fixed example; every other sentence repeats no number or id.
    for (const reason of (Object.keys(CONNECT_MESSAGES) as (keyof typeof CONNECT_MESSAGES)[]).filter((r) => r !== "invalid_number")) expect(connectMessage(reason, true, true)).not.toMatch(/\+\d|[0-9a-f]{8}-/);
  });

  it("anything thrown becomes one plain sentence", async () => {
    h.runConnect.mockRejectedValue(new Error("boom with a secret"));
    expect(await connectAgent(TENANT, "+15125550177")).toEqual({ ok: false, message: CONNECT_MESSAGES.failed });
  });
});

describe("the confirm step", () => {
  it("success: the sentence for each state, not a failure", async () => {
    expect(await confirmOutcome(async () => ({ ok: true, state: "connected" }))).toEqual({ message: "Connected.", failed: false });
    expect(await confirmOutcome(async () => ({ ok: true, state: "number_changed" }))).toEqual({ message: "The number was changed.", failed: false });
    expect(await confirmOutcome(async () => ({ ok: true, state: "repaired" }))).toEqual({ message: "The connection was repaired.", failed: false });
  });

  it("failure: the action's own sentence, marked as a failure", async () => {
    expect(await confirmOutcome(async () => ({ ok: false, message: "Phonic could not be reached." }))).toEqual({ message: "Phonic could not be reached.", failed: true });
  });

  it("an action that throws: one plain sentence, never the error", async () => {
    expect(await confirmOutcome(async () => { throw new Error("secret detail"); })).toEqual({ message: CONNECT_MESSAGES.failed, failed: true });
  });
});

describe("messages", () => {
  it("say 'Nothing was changed.' only when nothing was, and no sentence repeats a number or an id", () => {
    for (const reason of Object.keys(CONNECT_MESSAGES) as (keyof typeof CONNECT_MESSAGES)[]) {
      expect(CONNECT_MESSAGES[reason]).not.toMatch(/Nothing was changed/);
      expect(connectMessage(reason, true)).not.toMatch(/Nothing was changed/);
    }
    expect(connectMessage("agent_gone", false)).toContain("Nothing was changed.");
    expect(connectMessage("agent_gone", true)).toContain("did not finish");
    expect(connectMessage("unreadable", true)).toContain("not in a form we could read");
    expect(connectMessage("rejected", false)).toContain("did not accept");
  });
});
