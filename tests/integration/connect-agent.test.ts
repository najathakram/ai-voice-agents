/**
 * P51 integration: connect an agent and a number against the LOCAL Supabase stack with a fake Phonic (an injected fetch, no
 * network, no real key). Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPhonicClient } from "@/integrations/phonic/client";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { agentSlug, connectAgent, type ConnectDeps } from "@/modules/receptionist/connect";
import { connectDeps } from "@/modules/receptionist/connect-server";
import { HOLDING_GREETING, HOLDING_PROMPT } from "@/modules/receptionist/holding-lines";
import { hasToolCredential } from "@/modules/receptionist/publish-server";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { authenticateTool } from "@/server/tool-auth";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { serviceClient } from "../support/local-db";

const db = serviceClient();
const REAL_PROJECT_ID = `proj_real_${randomUUID().slice(0, 8)}`; // differs from the name "main"
const tenants: string[] = [];
const numberFor = (n: number) => `+1555${String(Math.floor(Math.random() * 9000) + 1000)}${String(n).padStart(3, "0")}`;

async function tenant(label: string, agent?: { status: "draft" | "active"; providerAgentId: string }) {
  const suffix = randomUUID().slice(0, 8);
  const t = await db.from("tenants").insert({ slug: `${label}-${suffix}`, name: `${label} ${suffix} (synthetic)`, status: "active", timezone: "America/Chicago" }).select("id").single();
  if (t.error) throw t.error;
  tenants.push(t.data.id as string);
  let agentId: string | null = null;
  if (agent) {
    const a = await db.from("agents").insert({ tenant_id: t.data.id, provider_agent_id: agent.providerAgentId, provider_project_id: "proj_placeholder", name: `${label}-r`, status: agent.status }).select("id").single();
    if (a.error) throw a.error;
    agentId = a.data.id as string;
  }
  return { tenantId: t.data.id as string, agentId };
}

/** A tiny in-memory Phonic: agents by name, tools by name, and the calls it saw. Never reads the real network. */
function fakePhonic() {
  const agents = new Map<string, { id: string; slug: string; body: Record<string, unknown> }>();
  const tools = new Map<string, Record<string, unknown>>();
  const seen: { method: string; path: string; project: string | null; body?: Record<string, unknown> }[] = [];
  const control = { failToolCreateAt: 0, toolCreates: 0 };
  const json = (status: number, data: unknown = {}) => new Response(JSON.stringify(data), { status });
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
    const path = u.pathname.replace("/v1", "");
    seen.push({ method, path, project: u.searchParams.get("project"), body });
    if (path === "/tools" && method === "POST") {
      control.toolCreates += 1;
      if (control.toolCreates === control.failToolCreateAt) return json(500);
      if (tools.has(body!.name as string)) return json(409);
      tools.set(body!.name as string, { ...body, id: `tool_${randomUUID().slice(0, 8)}` });
      return json(201);
    }
    const tool = /^\/tools\/(.+)$/.exec(path);
    if (tool) {
      const key = decodeURIComponent(tool[1]!);
      if (method === "GET") return tools.has(key) ? json(200, { tool: tools.get(key) }) : json(404);
      const found = [...tools.values()].find((t) => t.id === key);
      if (!found) return json(404);
      Object.assign(found, body);
      return json(200);
    }
    if (method === "POST" && path === "/agents") {
      const slug = body!.name as string;
      if (agents.has(slug)) return json(409);
      const id = `agent_${randomUUID().slice(0, 8)}`;
      agents.set(slug, { id, slug, body: body! });
      return json(201, { id, name: slug });
    }
    const key = decodeURIComponent(path.replace("/agents", "").replace(/^\//, ""));
    const found = [...agents.values()].find((a) => a.slug === key || a.id === key);
    if (!found) return json(404);
    if (method === "PATCH") {
      found.body = { ...found.body, ...body };
      return json(200, { success: true });
    }
    return json(200, { agent: { id: found.id, project: { id: REAL_PROJECT_ID, name: "main" } } });
  }) as unknown as typeof fetch;
  return { agents, tools, seen, control, client: createPhonicClient({ apiKey: "pk_test_not_real", fetch: fetchFn }) };
}
type Fake = ReturnType<typeof fakePhonic>;

async function depsFor(tenantId: string, phonic: Fake, patch: Partial<ConnectDeps> = {}): Promise<ConnectDeps> {
  const base = await connectDeps(tenantId, null);
  if (!base) throw new Error("tenant missing");
  return { ...base, phonic: phonic.client, hasKey: async () => true, toolsBaseUrl: "https://app.example.test", ...patch };
}

/** The bearer every tool of this business carries (the same in all eight), as Phonic holds it. */
function bearersOf(phonic: Fake): string[] {
  return [...new Set([...phonic.tools.values()].map((t) => (t.endpoint_headers as { Authorization: string }).Authorization.replace("Bearer ", "")))];
}
const headers = (token: string) => new Headers({ authorization: `Bearer ${token}` });
const allSecretsFree = async (tenantId: string, secret: string) =>
  JSON.stringify([
    (await db.from("tool_credentials").select("*").eq("tenant_id", tenantId)).data,
    (await db.from("audit_log").select("*").eq("tenant_id", tenantId)).data,
    (await db.from("agents").select("*").eq("tenant_id", tenantId)).data,
    (await db.from("phone_numbers").select("*").eq("tenant_id", tenantId)).data,
  ]).includes(secret);

afterAll(async () => {
  for (const id of tenants) {
    // The audit trail is append-only: a business with audit rows stays (as in the other specs); anything else is a real failure.
    const { error } = await db.from("tenants").delete().eq("id", id);
    if (error && !/append-only/.test(error.message)) throw error;
  }
});

beforeAll(() => {
  expect(REAL_PROJECT_ID).not.toBe("main");
});

describe("connectAgent on the real database", () => {
  it("a draft row keeps its id and becomes active; every tool carries the bearer in its headers and the real tool check accepts it", async () => {
    const t = await tenant("connect-draft", { status: "draft", providerAgentId: `agent_placeholder_${randomUUID().slice(0, 8)}` });
    const phonic = fakePhonic();
    const number = numberFor(1);
    const out = await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, number);
    expect(out).toMatchObject({ ok: true, value: { state: "connected", agentId: t.agentId } });
    const row = await db.from("agents").select("status, provider_project_id, provider_project_name, provider_agent_id").eq("id", t.agentId!).single();
    expect(row.data).toMatchObject({ status: "active", provider_project_id: REAL_PROJECT_ID, provider_project_name: "main", provider_agent_id: phonic.agents.get(agentSlug(t.tenantId))!.id });
    expect((await db.from("phone_numbers").select("forwarding_did, agent_id").eq("tenant_id", t.tenantId)).data).toEqual([{ forwarding_did: number, agent_id: t.agentId }]);

    // The agent: the holding greeting and no tools, no template variables at all.
    const agentBody = phonic.agents.get(agentSlug(t.tenantId))!.body;
    expect(agentBody).toMatchObject({ generate_welcome_message: false, welcome_message: HOLDING_GREETING, tools: [] });
    expect(agentBody).not.toHaveProperty("template_variables");
    // The tools: nine, named for this agent, each with the one bearer. No unnamed plain tool exists.
    const suffix = t.agentId!.replace(/-/g, "").slice(0, 12);
    expect([...phonic.tools.keys()].sort()).toEqual(["book_visit", "callback", "check_availability", "decline_recording", "emergency", "knowledge", "lead", "pricing", "text_consent"].map((n) => `${n}_${suffix}`).sort());
    const [token] = bearersOf(phonic);
    expect(bearersOf(phonic)).toHaveLength(1);
    expect(token!.startsWith(`${t.agentId}.`)).toBe(true);
    expect(await authenticateTool(headers(token!))).toEqual({ tenantId: t.tenantId, agentId: t.agentId });
    expect(await authenticateTool(headers(`${t.agentId}.wrong-secret`))).toBeNull();
    const secret = token!.split(".")[1]!;
    expect(await allSecretsFree(t.tenantId, secret)).toBe(false);
    const audit = (await db.from("audit_log").select("metadata").eq("tenant_id", t.tenantId).eq("action", "agent.connected")).data!;
    expect(audit).toHaveLength(1);
    expect(Object.keys(audit[0]!.metadata as object).sort()).toEqual(["agent_id", "credential_id", "phone_number_id"]);
    expect(JSON.stringify((await db.from("audit_log").select("*").eq("tenant_id", t.tenantId)).data)).not.toContain(number.slice(1));
    // The lease is free again.
    const lease = await db.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: `agent-connect:${t.tenantId}`, p_seconds: 5 });
    expect(typeof lease.data).toBe("string");
    await db.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: `agent-connect:${t.tenantId}`, p_token: lease.data });
    // Changing the number of the connected agent: one PATCH of the number, no tool written, the secret still works.
    const before = phonic.seen.length;
    const other = numberFor(2);
    expect(await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, other)).toMatchObject({ ok: true, value: { state: "number_changed" } });
    expect(phonic.seen.slice(before).map((s) => s.method)).toEqual(["PATCH"]);
    expect(phonic.seen.at(-1)!.body).toEqual({ phone_number: "custom", custom_phone_numbers: [other] });
    expect(await authenticateTool(headers(token!))).toEqual({ tenantId: t.tenantId, agentId: t.agentId });
  });

  it("retry after a crash before our transaction: no second agent, the agent gets the same holding body, and a new secret replaces the old one in every tool", async () => {
    const t = await tenant("connect-crash", { status: "draft", providerAgentId: `agent_placeholder_${randomUUID().slice(0, 8)}` });
    const phonic = fakePhonic();
    const base = await depsFor(t.tenantId, phonic);
    let crashed = false;
    const crashing: ConnectDeps = {
      ...base,
      service: {
        rpc: async (fn, args) => {
          if (fn === SERVICE_RPC.agentConnect && !crashed) {
            crashed = true;
            return { data: null, error: { message: "connection lost" } };
          }
          return base.service.rpc(fn, args);
        },
      },
    };
    expect(await connectAgent(crashing, t.tenantId, numberFor(3))).toEqual({ ok: false, reason: "failed", changed: true });
    expect(phonic.agents.size).toBe(1);
    expect((await db.from("agents").select("status").eq("id", t.agentId!).single()).data!.status).toBe("draft");
    const [firstToken] = bearersOf(phonic);
    expect(await authenticateTool(headers(firstToken!))).toBeNull(); // nothing is stored yet
    expect(await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, numberFor(3))).toMatchObject({ ok: true });
    expect(phonic.agents.size).toBe(1);
    expect(phonic.seen.filter((s) => s.method === "POST" && s.path === "/agents")).toHaveLength(1);
    // The found agent got the same holding body as a new one: greeting, prompt, no generated greeting, no tools.
    const patch = phonic.seen.filter((s) => s.method === "PATCH" && s.path.startsWith("/agents/")).at(-1)!.body!;
    expect(patch).toMatchObject({ generate_welcome_message: false, welcome_message: HOLDING_GREETING, system_prompt: HOLDING_PROMPT, tools: [] });
    expect(bearersOf(phonic)).toHaveLength(1);
    const [secondToken] = bearersOf(phonic);
    expect(secondToken).not.toBe(firstToken);
    expect(await authenticateTool(headers(secondToken!))).toEqual({ tenantId: t.tenantId, agentId: t.agentId });
    expect(await authenticateTool(headers(firstToken!))).toBeNull();
  });

  it("an agent found by slug that another business holds is never overwritten", async () => {
    const t = await tenant("connect-slug");
    const phonic = fakePhonic();
    await phonic.client.createAgent("main", { name: agentSlug(t.tenantId), system_prompt: "not ours" });
    const theirs = phonic.agents.get(agentSlug(t.tenantId))!.id;
    await tenant("connect-slug-owner", { status: "active", providerAgentId: theirs });
    const before = phonic.seen.length;
    expect(await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, numberFor(4))).toEqual({ ok: false, reason: "agent_taken", changed: false });
    expect(phonic.seen.slice(before).map((s) => s.method)).toEqual(["GET"]);
    expect(phonic.agents.get(agentSlug(t.tenantId))!.body.system_prompt).toBe("not ours");
    expect((await db.from("agents").select("id").eq("tenant_id", t.tenantId)).data).toEqual([]);
  });

  it("a number another business holds is refused before Phonic is touched, and by the database when the early check is skipped", async () => {
    const first = await tenant("connect-num-a");
    const second = await tenant("connect-num-b");
    const number = numberFor(5);
    expect((await connectAgent(await depsFor(first.tenantId, fakePhonic()), first.tenantId, number)).ok).toBe(true);
    const phonic = fakePhonic();
    expect(await connectAgent(await depsFor(second.tenantId, phonic), second.tenantId, number)).toEqual({ ok: false, reason: "number_unavailable", changed: false });
    expect(phonic.seen).toEqual([]);
    const skip = await depsFor(second.tenantId, phonic, { numberHeld: async () => false });
    expect(await connectAgent(skip, second.tenantId, number)).toMatchObject({ ok: false, reason: "number_unavailable" });
    expect((await db.from("agents").select("id").eq("tenant_id", second.tenantId)).data).toEqual([]);
  });

  it("a business's unlinked number row keeps working: the same number is accepted and the row is reused, a different one replaces it", async () => {
    const t = await tenant("connect-reuse");
    const mine = numberFor(9);
    const row = await db.from("phone_numbers").insert({ tenant_id: t.tenantId, public_number: numberFor(10), forwarding_did: mine }).select("id").single();
    if (row.error) throw row.error;
    const phonic = fakePhonic();
    expect(await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, mine)).toMatchObject({ ok: true });
    expect((await db.from("phone_numbers").select("id, forwarding_did").eq("tenant_id", t.tenantId)).data).toEqual([{ id: row.data.id, forwarding_did: mine }]);
    const next = numberFor(11);
    expect(await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, next)).toMatchObject({ ok: true, value: { state: "number_changed" } });
    expect((await db.from("phone_numbers").select("id, forwarding_did").eq("tenant_id", t.tenantId)).data).toEqual([{ id: row.data.id, forwarding_did: next }]);
  });

  it("two connects at once leave one active agent and one live credential", async () => {
    const t = await tenant("connect-race");
    const phonic = fakePhonic();
    const results = await Promise.all([0, 1].map(async () => connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, numberFor(6))));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(phonic.seen.filter((s) => s.method === "POST" && s.path === "/agents")).toHaveLength(1);
    const agents = (await db.from("agents").select("id, status").eq("tenant_id", t.tenantId)).data!;
    expect(agents).toHaveLength(1);
    expect(agents[0]!.status).toBe("active");
    expect((await db.from("tool_credentials").select("id").eq("tenant_id", t.tenantId).eq("revoked", false)).data).toHaveLength(1);
  });

  it("a stalled first connect cannot finish after a second admin took the lease", async () => {
    const t = await tenant("connect-stalled", { status: "draft", providerAgentId: `agent_placeholder_${randomUUID().slice(0, 8)}` });
    const name = `agent-connect:${t.tenantId}`;
    const first = (await db.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: name, p_seconds: 1 })).data as string;
    await new Promise((r) => setTimeout(r, 1500));
    const second = (await db.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: name, p_seconds: 60 })).data as string;
    expect(typeof second).toBe("string");
    const args = (lease: string) => ({ p_tenant_id: t.tenantId, p_agent_id: t.agentId, p_provider_project: REAL_PROJECT_ID, p_provider_project_name: "main", p_provider_agent_id: `agent_stalled_${randomUUID().slice(0, 8)}`, p_number: numberFor(7), p_secret_hash: "a".repeat(64), p_actor: null, p_lease: lease });
    expect((await db.rpc(SERVICE_RPC.agentConnect, args(first))).error?.message).toContain("lease_lost");
    expect((await db.from("agents").select("status").eq("id", t.agentId!).single()).data!.status).toBe("draft");
    expect((await db.from("tool_credentials").select("id").eq("tenant_id", t.tenantId)).data).toEqual([]);
    expect((await db.rpc(SERVICE_RPC.agentConnect, args(second))).error).toBeNull();
    await db.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: name, p_token: second });
  });

  it("repair: a new secret in every tool, the old one dead, the live prompt, greeting and tool list untouched", async () => {
    const t = await tenant("connect-repair", { status: "draft", providerAgentId: `agent_placeholder_${randomUUID().slice(0, 8)}` });
    const phonic = fakePhonic();
    const number = numberFor(12);
    expect((await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, number)).ok).toBe(true);
    const [oldToken] = bearersOf(phonic);
    const before = phonic.seen.length;
    const out = await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, number, { repair: true });
    expect(out).toMatchObject({ ok: true, value: { state: "repaired", agentId: t.agentId } });
    const calls = phonic.seen.slice(before);
    // The agent's prompt, greeting and tool list are not written: only its number is sent again (a change that timed out is put right).
    const agentWrites = calls.filter((c) => c.path.startsWith("/agents") && c.method !== "GET");
    expect(agentWrites).toHaveLength(1);
    expect(Object.keys(agentWrites[0]!.body as object).sort()).toEqual(["custom_phone_numbers", "phone_number"]);
    expect(calls.filter((c) => c.method === "PATCH" && c.path.startsWith("/tools/"))).toHaveLength(9);
    for (const c of calls.filter((c) => c.method === "PATCH")) expect(c.body).not.toHaveProperty("type");
    expect(bearersOf(phonic)).toHaveLength(1);
    const [newToken] = bearersOf(phonic);
    expect(newToken).not.toBe(oldToken);
    expect(await authenticateTool(headers(newToken!))).toEqual({ tenantId: t.tenantId, agentId: t.agentId });
    expect(await authenticateTool(headers(oldToken!))).toBeNull();
    expect(await allSecretsFree(t.tenantId, newToken!.split(".")[1]!)).toBe(false);
    expect((await db.from("audit_log").select("metadata").eq("tenant_id", t.tenantId).eq("action", "agent.repaired")).data).toHaveLength(1);
  });

  it("a connect that fails halfway leaves no live credential, and a retry finishes it", async () => {
    const t = await tenant("connect-half", { status: "draft", providerAgentId: `agent_placeholder_${randomUUID().slice(0, 8)}` });
    const phonic = fakePhonic();
    const number = numberFor(13);
    expect((await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, number)).ok).toBe(true);
    const [oldToken] = bearersOf(phonic);
    // Repair, but the third tool answers 500 when it is written: make the tools missing first so they are created.
    phonic.tools.clear();
    phonic.control.toolCreates = 0;
    phonic.control.failToolCreateAt = 3;
    const out = await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, number, { repair: true });
    expect(out).toEqual({ ok: false, reason: "phonic_unavailable", changed: true });
    expect(await hasToolCredential(t.tenantId, t.agentId!)).toBe(false);
    expect(await authenticateTool(headers(oldToken!))).toBeNull();
    for (const token of bearersOf(phonic)) expect(await authenticateTool(headers(token))).toBeNull();
    phonic.control.failToolCreateAt = 0;
    expect((await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, number, { repair: true })).ok).toBe(true);
    expect(await hasToolCredential(t.tenantId, t.agentId!)).toBe(true);
    expect(phonic.tools.size).toBe(8);
    expect(bearersOf(phonic)).toHaveLength(1);
    expect(await authenticateTool(headers(bearersOf(phonic)[0]!))).toEqual({ tenantId: t.tenantId, agentId: t.agentId });
  });

  it("tool calls to a disabled agent are refused, and accepted again once it is back on", async () => {
    const t = await tenant("connect-disabled", { status: "draft", providerAgentId: `agent_placeholder_${randomUUID().slice(0, 8)}` });
    const phonic = fakePhonic();
    expect((await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, numberFor(14))).ok).toBe(true);
    const [token] = bearersOf(phonic);
    expect(await authenticateTool(headers(token!))).not.toBeNull();
    await db.from("agents").update({ status: "disabled" }).eq("id", t.agentId!);
    expect(await authenticateTool(headers(token!))).toBeNull();
    expect(await hasToolCredential(t.tenantId, t.agentId!)).toBe(false); // publishing is refused for a switched-off agent too
    await db.from("agents").update({ status: "active" }).eq("id", t.agentId!);
    expect(await authenticateTool(headers(token!))).not.toBeNull();
    expect(await hasToolCredential(t.tenantId, t.agentId!)).toBe(true);
  });

  it("an event for a draft agent is still stored (a real call is never dropped for the agent's status)", async () => {
    const providerAgentId = `agent_draft_${randomUUID().slice(0, 8)}`;
    const t = await tenant("connect-event", { status: "draft", providerAgentId });
    await db.from("agents").update({ provider_project_id: "proj_draft_events" }).eq("id", t.agentId!);
    const conv = conversationId();
    const body = JSON.stringify(endedPayload({ conversationId: conv, agentId: providerAgentId, projectId: "proj_draft_events" }));
    expect((await ingestPhonicWebhook(body, signedHeaders(body, process.env.PHONIC_WEBHOOK_SECRET!))).status).toBe(200);
    for (let i = 0; i < 10; i += 1) if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) break;
    const call = await db.from("calls").select("tenant_id, agent_id").eq("provider_conversation_id", conv).maybeSingle();
    expect(call.data).toEqual({ tenant_id: t.tenantId, agent_id: t.agentId });
  });
});
