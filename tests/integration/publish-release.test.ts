/**
 * P50: publish and roll back, on the real local database (service functions, lease, RLS) with a fake Phonic. Synthetic tenants.
 * Only this file's own rows are asserted on (L-008).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

process.env.APP_BASE_URL = "https://app.example.test";
const h = vi.hoisted(() => ({ client: null as unknown, jar: new Map<string, string>() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    getAll: () => [],
    set: () => undefined,
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }));

const { createRelease, approveRelease, publishRelease } = await import("@/modules/receptionist/releases");
const { loadStoredRelease, hasToolCredential } = await import("@/modules/receptionist/publish-server");
const { KnowledgeContentSchema, SERVICE_RPC } = await import("@/modules/receptionist/types");
const { allToolDefinitions } = await import("@/modules/receptionist/compile");
const { providerTool } = await import("@/modules/receptionist/tool-names");
const A = await import("@/modules/receptionist/agent-actions");
const { emptyContent } = await import("@/modules/receptionist/agent-screen");

const db = serviceClient();
type Member = { client: SupabaseClient; userId: string };
let a: SyntheticTenant;
let b: SyntheticTenant;
let owner: Member;
let manager: Member;
let staff: Member;
let otherOwner: Member;
let kvA: string;
const userIds: string[] = [];

const compileInput = (answer: string) => ({
  tenant: { name: "Publish Test (synthetic)", timezone: "America/New_York" },
  knowledge: KnowledgeContentSchema.parse({ ...emptyContent("Publish Test"), faqs: [{ id: "free", question: "Free estimates?", answer }] }),
  publishedAt: "2026-12-15T12:00:00Z",
  translations: [],
  tools: { baseUrl: "https://app.example.test" },
  spanishEvalPassed: false,
});

/** A fake Phonic that keeps what the last agent update said, so a test can compare it with the database. */
function fakePhonic(delayMs = 0) {
  const state = { prompt: null as string | null, welcome: null as string | null, tools: [] as string[], agentCalls: 0 };
  // The tools connect wrote for agent A, as Phonic holds them (with the header publish never sends).
  const held = new Map(allToolDefinitions("https://app.example.test").map((t) => [providerTool(t, a.agentId).name, { ...providerTool(t, a.agentId), endpoint_headers: { Authorization: "Bearer written-by-connect" } }]));
  return {
    state,
    writer: {
      async getTool(name: string) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        const found = held.get(name);
        return found ? { ok: true as const, data: { id: `tool_${name}`, fields: found as Record<string, unknown> } } : { ok: false as const, reason: "not_found" as const };
      },
      async createTool() {
        return { ok: true as const, data: null };
      },
      async createAgent() {
        return { ok: false as const, reason: "unavailable" as const };
      },
      async updateTool() {
        return { ok: true as const, data: null };
      },
      async updateAgent(_id: string, body: Record<string, unknown>) {
        state.agentCalls += 1;
        state.prompt = body.system_prompt as string;
        state.welcome = body.welcome_message as string;
        state.tools = body.tools as string[];
        return { ok: true as const, data: null };
      },
      async getAgent() {
        return { ok: true as const, data: { id: "agent_phonic_1", projectId: "proj_9f0c1d", project: "main", generateWelcomeMessage: false, system_prompt: state.prompt, welcome_message: state.welcome, tools: state.tools } };
      },
    },
  };
}
const depsFor = (phonic: ReturnType<typeof fakePhonic>) => ({
  service: db,
  phonic: phonic.writer,
  load: loadStoredRelease,
  toolsBaseUrl: "https://app.example.test",
  transferDestination: async () => null,
  hasToolCredential,
  inService: async () => true,
});

async function newRelease(t: SyntheticTenant, answer: string): Promise<string> {
  const created = await createRelease({ service: db }, { tenantId: t.tenantId, agentId: t.agentId, knowledgeVersionId: kvA, compile: compileInput(answer) });
  if (!created.ok) throw new Error("create failed");
  const approved = await approveRelease({ member: owner.client }, t.tenantId, created.value.id);
  if (!approved.ok) throw new Error("approve failed");
  return created.value.id;
}
const statusOf = async (id: string) => (await db.from("agent_releases").select("status").eq("id", id).single()).data!.status as string;
const publishedCount = async (t: SyntheticTenant) => (await db.from("agent_releases").select("id").eq("tenant_id", t.tenantId).eq("status", "published")).data!.length;
let T = "";
const as = (m: Member, t: SyntheticTenant) => {
  h.client = m.client;
  h.jar.set("active_tenant", t.tenantId);
  T = t.tenantId;
};

beforeAll(async () => {
  a = await createTenant(db, "pub-a");
  b = await createTenant(db, "pub-b");
  const mk = async (t: SyntheticTenant, role: "owner" | "manager" | "staff"): Promise<Member> => {
    const m = await createMemberSession(db, t.tenantId, role);
    userIds.push(m.userId);
    return m;
  };
  owner = await mk(a, "owner");
  manager = await mk(a, "manager");
  staff = await mk(a, "staff");
  otherOwner = await mk(b, "owner");
  const kv = await db
    .from("knowledge_versions")
    .insert({ tenant_id: a.tenantId, version: 1, status: "published", content: emptyContent("Publish Test"), published_at: new Date().toISOString() })
    .select("id")
    .single();
  if (kv.error) throw kv.error;
  kvA = kv.data.id as string;
  // P51's connect step does this for a real agent; here the hash is random.
  const cred = await db.rpc(SERVICE_RPC.toolCredentialRotate, { p_tenant_id: a.tenantId, p_agent_id: a.agentId, p_secret_hash: randomBytes(32).toString("hex"), p_actor: null });
  if (cred.error) throw cred.error;
});
afterAll(async () => {
  for (const t of [a, b]) await deleteTenant(db, t.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("the two service functions", () => {
  it("members, staff, another business's owner and anon are refused", async () => {
    const id = await newRelease(a, "Refusal check.");
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
    for (const who of [owner.client, manager.client, staff.client, otherOwner.client, anon]) {
      const mark = await who.rpc(SERVICE_RPC.agentReleaseMarkPublished, { p_tenant_id: a.tenantId, p_release_id: id, p_lease: "00000000-0000-4000-8000-000000000001", p_actor: null });
      expect(mark.error?.code).toBe("42501");
      const failed = await who.rpc(SERVICE_RPC.agentReleasePublishFailed, { p_tenant_id: a.tenantId, p_release_id: id, p_reason: "push_failed", p_actor: null });
      expect(failed.error?.code).toBe("42501");
    }
    expect(await statusOf(id)).toBe("approved");
  });
});

describe("publishRelease on the real database", () => {
  it("publishes, supersedes the previous release, rolls back, and keeps one published release", async () => {
    const phonic = fakePhonic();
    const r1 = await newRelease(a, "First answer.");
    const r2 = await newRelease(a, "Second answer.");
    expect(await publishRelease(depsFor(phonic), a.tenantId, r1, owner.userId)).toEqual({ ok: true, value: { version: 1 } });
    expect(await publishRelease(depsFor(phonic), a.tenantId, r2, owner.userId)).toEqual({ ok: true, value: { version: 2 } });
    expect([await statusOf(r1), await statusOf(r2), await publishedCount(a)]).toEqual(["superseded", "published", 1]);
    expect(phonic.state.prompt).toContain("Second answer.");
    expect(await publishRelease(depsFor(phonic), a.tenantId, r1, owner.userId)).toEqual({ ok: true, value: { version: 3 } });
    // The marker is clear again after a finished publish.
    expect((await db.from("agents").select("publishing_release_id").eq("id", a.agentId).single()).data!.publishing_release_id).toBeNull();
    expect([await statusOf(r1), await statusOf(r2), await publishedCount(a)]).toEqual(["published", "superseded", 1]);
    expect(phonic.state.prompt).toContain("First answer.");
    expect((await db.from("agents").select("published_version").eq("id", a.agentId).single()).data!.published_version).toBe(3);
    // The lease is free again.
    const lease = await db.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: `agent-publish:${a.agentId}`, p_seconds: 5 });
    expect(typeof lease.data).toBe("string");
    await db.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: `agent-publish:${a.agentId}`, p_token: lease.data });
    // Only ids in the audit rows.
    const audit = await db.from("audit_log").select("metadata, actor_user_id, actor_kind, resource_id").eq("tenant_id", a.tenantId).eq("action", "agent_release.published");
    for (const row of audit.data!) expect(Object.keys(row.metadata as object).sort()).toEqual(["agent_id", "from_status", "version"]);
    // Who published and who rolled back: the owner who acted.
    expect(audit.data!.map((r) => [r.actor_user_id, r.actor_kind])).toEqual(expect.arrayContaining([[owner.userId, "user"]]));
    expect(audit.data!.every((r) => r.actor_user_id === owner.userId)).toBe(true);
    expect(audit.data!.filter((r) => r.resource_id === r1).map((r) => (r.metadata as { from_status: string }).from_status)).toEqual(expect.arrayContaining(["approved", "superseded"]));
  });

  it("only an active owner can be the actor: a manager's id is refused by the database and nothing is pushed", async () => {
    const id = await newRelease(a, "Manager tries.");
    const phonic = fakePhonic();
    expect(await publishRelease(depsFor(phonic), a.tenantId, id, manager.userId)).toEqual({ ok: false, reason: "push_failed" });
    expect(phonic.state.agentCalls).toBe(0);
    expect(await statusOf(id)).toBe("approved");
  });

  it("a business cannot publish another business's release", async () => {
    const id = await newRelease(a, "Not for B.");
    expect(await publishRelease(depsFor(fakePhonic()), b.tenantId, id)).toEqual({ ok: false, reason: "not_found" });
    expect(await statusOf(id)).toBe("approved");
  });

  it("two people publishing at once: one goes through, the other is told to wait, and the database agrees with Phonic", async () => {
    const phonic = fakePhonic(30);
    const r1 = await newRelease(a, "Racer one.");
    const r2 = await newRelease(a, "Racer two.");
    const [x, y] = await Promise.all([publishRelease(depsFor(phonic), a.tenantId, r1), publishRelease(depsFor(phonic), a.tenantId, r2)]);
    expect([x.ok, y.ok].sort()).toEqual([false, true]);
    expect([x, y].find((r) => !r.ok)).toEqual({ ok: false, reason: "publish_in_progress" });
    expect(phonic.state.agentCalls).toBe(1);
    expect(await publishedCount(a)).toBe(1);
    const live = await db.from("agent_releases").select("id, config").eq("tenant_id", a.tenantId).eq("status", "published").single();
    expect((live.data!.config as { agent: { system_prompt: string } }).agent.system_prompt).toBe(phonic.state.prompt);
  });

  it("two marks racing on one lease leave exactly one published release", async () => {
    const r1 = await newRelease(a, "Mark one.");
    const r2 = await newRelease(a, "Mark two.");
    const lease = await db.rpc(SERVICE_RPC.jobLeaseAcquire, { p_name: `agent-publish:${a.agentId}`, p_seconds: 30 });
    const args = (id: string) => ({ p_tenant_id: a.tenantId, p_release_id: id, p_lease: lease.data, p_actor: null });
    const out = await Promise.all([db.rpc(SERVICE_RPC.agentReleaseMarkPublished, args(r1)), db.rpc(SERVICE_RPC.agentReleaseMarkPublished, args(r2))]);
    expect(out.map((o) => o.error)).toEqual([null, null]);
    expect(await publishedCount(a)).toBe(1);
    await db.rpc(SERVICE_RPC.jobLeaseRelease, { p_name: `agent-publish:${a.agentId}`, p_token: lease.data });
  });

  it("a failed attempt is recorded as an audit row and publishes nothing", async () => {
    const id = await newRelease(a, "Will fail.");
    const phonic = fakePhonic();
    phonic.writer.updateAgent = async () => ({ ok: false as unknown as true, reason: "conflict" }) as never;
    const before = await publishedCount(a);
    expect(await publishRelease(depsFor(phonic), a.tenantId, id)).toEqual({ ok: false, reason: "push_failed" });
    expect(await statusOf(id)).toBe("approved");
    expect(await publishedCount(a)).toBe(before);
    const rows = await db.from("audit_log").select("metadata").eq("resource_id", id).eq("action", "agent_release.publish_failed");
    expect(rows.data!.map((r) => r.metadata)).toEqual([{ agent_id: a.agentId, reason: "push_conflict" }]);
    // The marker stays: the update started and did not finish.
    expect((await db.from("agents").select("publishing_release_id").eq("id", a.agentId).single()).data!.publishing_release_id).toBe(id);
  });
});

describe("the credential gate", () => {
  const rotate = (t: SyntheticTenant) => db.rpc(SERVICE_RPC.toolCredentialRotate, { p_tenant_id: t.tenantId, p_agent_id: t.agentId, p_secret_hash: randomBytes(32).toString("hex"), p_actor: null });

  it("a live credential row opens it; none, a revoked one, or another business's row does not", async () => {
    expect(await hasToolCredential(a.tenantId, a.agentId)).toBe(true);
    // b's agent has no row yet; a's row does not count for it, and b's id with a's agent finds nothing.
    expect(await hasToolCredential(b.tenantId, b.agentId)).toBe(false);
    expect(await hasToolCredential(b.tenantId, a.agentId)).toBe(false);
    expect(await hasToolCredential(a.tenantId, b.agentId)).toBe(false);
    expect((await rotate(b)).error).toBeNull();
    expect(await hasToolCredential(b.tenantId, b.agentId)).toBe(true);
    await db.from("tool_credentials").update({ revoked: true }).eq("tenant_id", b.tenantId);
    expect(await hasToolCredential(b.tenantId, b.agentId)).toBe(false);
  });

  it("an agent without a live credential: publishRelease refuses before any push, and the screen reads it as not connected", async () => {
    const id = await newRelease(a, "Gate check.");
    const phonic = fakePhonic();
    expect(await publishRelease({ ...depsFor(phonic), hasToolCredential: (_t, ag) => hasToolCredential(b.tenantId, ag) }, a.tenantId, id)).toEqual({ ok: false, reason: "not_connected" });
    expect(phonic.state.agentCalls).toBe(0);
    expect(await statusOf(id)).toBe("approved");
    // The owner action, for business B whose only credential is revoked, creates no release.
    as(otherOwner, b);
    expect(await A.publishReceptionist(T)).toEqual({ ok: false, code: "no_knowledge" });
    await db.from("knowledge_versions").insert({ tenant_id: b.tenantId, version: 1, status: "published", content: emptyContent("B"), published_at: new Date().toISOString() });
    expect(await A.publishReceptionist(T)).toEqual({ ok: false, code: "not_connected" });
    expect((await db.from("agent_releases").select("id").eq("tenant_id", b.tenantId)).data).toEqual([]);
  });
});

describe("the owner actions", () => {
  it("only an owner publishes or rolls back; staff and managers are refused", async () => {
    for (const who of [manager, staff]) {
      as(who, a);
      expect(await A.publishReceptionist(T)).toEqual({ ok: false, code: "forbidden" });
      expect(await A.rollBackReceptionist(T)).toEqual({ ok: false, code: "forbidden" });
    }
  });

  it("roll back with nothing replaced is not_found", async () => {
    as(otherOwner, b);
    expect(await A.rollBackReceptionist(T)).toEqual({ ok: false, code: "not_found" });
  });
});
