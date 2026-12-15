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
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { authenticateTool } from "@/server/tool-auth";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { deleteTenant, serviceClient } from "../support/local-db";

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

/** A tiny in-memory Phonic: agents by slug, with the calls it saw. Never reads the real network. */
function fakePhonic() {
  const agents = new Map<string, { id: string; slug: string; body: Record<string, unknown> }>();
  const seen: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
    seen.push({ method, path: u.pathname, body });
    const key = decodeURIComponent(u.pathname.replace("/v1/agents", "").replace(/^\//, ""));
    const found = [...agents.values()].find((a) => a.slug === key || a.id === key);
    if (method === "POST" && u.pathname === "/v1/agents") {
      const slug = body!.slug as string;
      if (agents.has(slug)) return new Response("{}", { status: 409 });
      const id = `agent_${randomUUID().slice(0, 8)}`;
      agents.set(slug, { id, slug, body: body! });
      return new Response(JSON.stringify({ id, name: slug }), { status: 201 });
    }
    if (!found) return new Response("{}", { status: 404 });
    if (method === "PATCH") {
      found.body = { ...found.body, ...body };
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ agent: { id: found.id, project: { id: REAL_PROJECT_ID, name: "main" } } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { agents, seen, client: createPhonicClient({ apiKey: "pk_test_not_real", fetch: fetchFn }) };
}

async function depsFor(tenantId: string, phonic: ReturnType<typeof fakePhonic>, patch: Partial<ConnectDeps> = {}): Promise<ConnectDeps> {
  const base = await connectDeps(tenantId, null);
  if (!base) throw new Error("tenant missing");
  return { ...base, phonic: phonic.client, hasKey: async () => true, ...patch };
}

const tokenOf = (phonic: ReturnType<typeof fakePhonic>, tenantId: string) => (phonic.agents.get(agentSlug(tenantId))!.body.template_variables as { tool_secret: string }).tool_secret;
const headers = (token: string) => new Headers({ authorization: `Bearer ${token}` });

afterAll(async () => {
  for (const id of tenants) await deleteTenant(db, id);
});

beforeAll(() => {
  expect(REAL_PROJECT_ID).not.toBe("main");
});

describe("connectAgent on the real database", () => {
  it("a draft row (the demo placeholder) keeps its id, becomes active with the project id and name, and its secret verifies through the real tool check", async () => {
    const t = await tenant("connect-draft", { status: "draft", providerAgentId: `agent_placeholder_${randomUUID().slice(0, 8)}` });
    const phonic = fakePhonic();
    const number = numberFor(1);
    const out = await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, number);
    expect(out).toMatchObject({ ok: true, value: { state: "connected", agentId: t.agentId } });
    const row = await db.from("agents").select("status, provider_project_id, provider_project_name, provider_agent_id").eq("id", t.agentId!).single();
    expect(row.data).toMatchObject({ status: "active", provider_project_id: REAL_PROJECT_ID, provider_project_name: "main", provider_agent_id: phonic.agents.get(agentSlug(t.tenantId))!.id });
    expect((await db.from("phone_numbers").select("forwarding_did, agent_id").eq("tenant_id", t.tenantId)).data).toEqual([{ forwarding_did: number, agent_id: t.agentId }]);
    // The token Phonic holds is `<agent id>.<secret>`; our database holds only the hash, and the real check accepts the token.
    const token = tokenOf(phonic, t.tenantId);
    expect(token.startsWith(`${t.agentId}.`)).toBe(true);
    expect(await authenticateTool(headers(token))).toEqual({ tenantId: t.tenantId, agentId: t.agentId });
    expect(await authenticateTool(headers(`${t.agentId}.wrong-secret`))).toBeNull();
    const secret = token.split(".")[1]!;
    const everything = JSON.stringify([
      (await db.from("tool_credentials").select("*").eq("tenant_id", t.tenantId)).data,
      (await db.from("audit_log").select("*").eq("tenant_id", t.tenantId)).data,
      (await db.from("agents").select("*").eq("tenant_id", t.tenantId)).data,
      (await db.from("phone_numbers").select("*").eq("tenant_id", t.tenantId)).data,
    ]);
    expect(everything).not.toContain(secret);
    // The number lives in phone_numbers only, never in the audit trail.
    expect(JSON.stringify((await db.from("audit_log").select("*").eq("tenant_id", t.tenantId)).data)).not.toContain(number.slice(1));
    const audit = (await db.from("audit_log").select("metadata").eq("tenant_id", t.tenantId).eq("action", "agent.connected")).data!;
    expect(audit).toHaveLength(1);
    expect(Object.keys(audit[0]!.metadata as object).sort()).toEqual(["agent_id", "credential_id", "phone_number_id"]);
    // The lease is free again.
    const lease = await db.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: `agent-connect:${t.tenantId}`, p_seconds: 5 });
    expect(typeof lease.data).toBe("string");
    await db.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: `agent-connect:${t.tenantId}`, p_token: lease.data });
    // Changing the number of the connected agent: no create, no new secret.
    const before = phonic.seen.length;
    const other = numberFor(2);
    expect(await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, other)).toMatchObject({ ok: true, value: { state: "number_changed" } });
    expect(phonic.seen.slice(before).map((s) => s.method)).toEqual(["PATCH"]);
    expect(phonic.seen.at(-1)!.body).toEqual({ phone_number: "custom", custom_phone_numbers: [other] });
    expect(await authenticateTool(headers(token))).toEqual({ tenantId: t.tenantId, agentId: t.agentId });
  });

  it("retry after a crash between Phonic and our transaction: no second agent, a new secret replaces the old one", async () => {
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
    expect(await connectAgent(crashing, t.tenantId, numberFor(3))).toEqual({ ok: false, reason: "failed" });
    expect(phonic.agents.size).toBe(1);
    expect((await db.from("agents").select("status").eq("id", t.agentId!).single()).data!.status).toBe("draft");
    const firstToken = tokenOf(phonic, t.tenantId);
    expect(await authenticateTool(headers(firstToken))).toBeNull(); // nothing is stored yet
    expect(await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, numberFor(3))).toMatchObject({ ok: true });
    expect(phonic.agents.size).toBe(1);
    expect(phonic.seen.filter((s) => s.method === "POST")).toHaveLength(1);
    const secondToken = tokenOf(phonic, t.tenantId);
    expect(secondToken).not.toBe(firstToken);
    expect(await authenticateTool(headers(secondToken))).toEqual({ tenantId: t.tenantId, agentId: t.agentId });
    expect(await authenticateTool(headers(firstToken))).toBeNull();
  });

  it("an agent found by slug that another business holds is never overwritten", async () => {
    const t = await tenant("connect-slug");
    const phonic = fakePhonic();
    await phonic.client.createAgent("main", { slug: agentSlug(t.tenantId), template_variables: { tool_secret: "not-ours" } });
    const theirs = phonic.agents.get(agentSlug(t.tenantId))!.id;
    await tenant("connect-slug-owner", { status: "active", providerAgentId: theirs });
    const before = phonic.seen.length;
    expect(await connectAgent(await depsFor(t.tenantId, phonic), t.tenantId, numberFor(4))).toEqual({ ok: false, reason: "agent_taken" });
    expect(phonic.seen.slice(before).map((s) => s.method)).toEqual(["GET"]);
    expect(phonic.agents.get(agentSlug(t.tenantId))!.body.template_variables).toEqual({ tool_secret: "not-ours" });
    expect((await db.from("agents").select("id").eq("tenant_id", t.tenantId)).data).toEqual([]);
  });

  it("a number another business holds is refused before and after Phonic", async () => {
    const first = await tenant("connect-num-a");
    const second = await tenant("connect-num-b");
    const number = numberFor(5);
    expect((await connectAgent(await depsFor(first.tenantId, fakePhonic()), first.tenantId, number)).ok).toBe(true);
    const phonic = fakePhonic();
    expect(await connectAgent(await depsFor(second.tenantId, phonic), second.tenantId, number)).toEqual({ ok: false, reason: "number_unavailable" });
    expect(phonic.seen).toEqual([]);
    // The database says no even when the early check is skipped.
    const skip = await depsFor(second.tenantId, phonic, { numberHeld: async () => false });
    expect(await connectAgent(skip, second.tenantId, number)).toEqual({ ok: false, reason: "number_unavailable" });
    expect((await db.from("agents").select("id").eq("tenant_id", second.tenantId)).data).toEqual([]);
  });

  it("two connects at once leave one active agent and one credential", async () => {
    const t = await tenant("connect-race");
    const phonic = fakePhonic();
    const ids = [randomUUID(), randomUUID()];
    const results = await Promise.all(
      ids.map(async (id) => connectAgent(await depsFor(t.tenantId, phonic, { newId: () => id }), t.tenantId, numberFor(6))),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(phonic.seen.filter((s) => s.method === "POST")).toHaveLength(1);
    const agents = (await db.from("agents").select("id, status").eq("tenant_id", t.tenantId)).data!;
    expect(agents).toHaveLength(1);
    expect(agents[0]!.status).toBe("active");
    expect((await db.from("tool_credentials").select("id").eq("tenant_id", t.tenantId).eq("revoked", false)).data).toHaveLength(1);
  });

  it("the database alone keeps one active agent when two connects with different ids overlap (the lease is lost)", async () => {
    const t = await tenant("connect-race-db");
    const args = (id: string, n: string) => ({ p_tenant_id: t.tenantId, p_agent_id: id, p_provider_project: REAL_PROJECT_ID, p_provider_project_name: "main", p_provider_agent_id: `agent_${id.slice(0, 8)}`, p_number: n, p_secret_hash: "a".repeat(64), p_actor: null });
    const [x, y] = [randomUUID(), randomUUID()];
    const [a, b] = await Promise.all([db.rpc(SERVICE_RPC.agentConnect, args(x, numberFor(7))), db.rpc(SERVICE_RPC.agentConnect, args(y, numberFor(8)))]);
    expect([a.error, b.error].filter(Boolean)).toHaveLength(1);
    expect((await db.from("agents").select("id").eq("tenant_id", t.tenantId).eq("status", "active")).data).toHaveLength(1);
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
