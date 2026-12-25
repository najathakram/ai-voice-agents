/**
 * P50: the real owner actions (publish, roll back), the real database and the real knowledge tool route, with a fake Phonic
 * behind the fetch seam. What was approved is what was sent; a failed push is visible and recovers from the screen's own
 * action; facts reach callers only at Publish and come back at Roll back. Synthetic tenant. The Phonic address is one that
 * goes nowhere, and every Phonic request is answered by the fake below.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const PHONIC = "http://phonic.fake.invalid/v1";
process.env.APP_BASE_URL = "https://app.example.test";
process.env.PHONIC_BASE_URL = PHONIC;
process.env.PHONIC_API_KEY = "test-key-not-real";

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

const A = await import("@/modules/receptionist/agent-actions");
const { loadPublishView, compileForTenant, publishDeps } = await import("@/modules/receptionist/publish-server");
const { transferNote } = await import("@/modules/receptionist/agent-screen");
const { SERVICE_RPC } = await import("@/modules/receptionist/types");
const { emptyContent } = await import("@/modules/receptionist/agent-screen");
const emptyKnowledge = () => emptyContent("Other Business");
const { allToolDefinitions } = await import("@/modules/receptionist/compile");
const { providerTool, providerToolName } = await import("@/modules/receptionist/tool-names");
const { POST: knowledge } = await import("@/app/api/tools/knowledge/route");

const db = serviceClient();
const realFetch = globalThis.fetch;

/** The fake Phonic: one agent (id differs from the project name), tools by name, switches for failures. */
const phonic = {
  log: [] as { method: string; path: string; project: string | null }[],
  prompt: "",
  welcome: "",
  agentTools: [] as string[],
  tools: new Map<string, Record<string, unknown>>(),
  patchBodies: [] as Record<string, unknown>[],
  toolPatches: [] as { id: string; body: Record<string, unknown> }[],
  failPatchAgent: 0,
  failReadbackOnce: false,
  patched: false,
};
function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (!String(input instanceof Request ? input.url : input).startsWith(PHONIC)) return realFetch(input as string, init);
  const method = init?.method ?? "GET";
  const path = url.pathname.replace("/v1", "");
  phonic.log.push({ method, path, project: url.searchParams.get("project") });
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  const json = (status: number, data: unknown) => Promise.resolve(new Response(JSON.stringify(data), { status }));
  const agentPath = `/agents/${agentIdHolder.id}`;
  if (path === agentPath && method === "GET") {
    if (phonic.failReadbackOnce && phonic.patched) {
      phonic.failReadbackOnce = false;
      return json(500, {});
    }
    return json(200, {
      agent: {
        id: agentIdHolder.id,
        project: { id: "proj_9f0c1d", name: "main" },
        system_prompt: phonic.prompt,
        welcome_message: phonic.welcome,
        generate_welcome_message: false,
        tools: phonic.agentTools,
      },
    });
  }
  if (path === agentPath && method === "PATCH") {
    if (phonic.failPatchAgent > 0) {
      phonic.failPatchAgent -= 1;
      return json(500, {});
    }
    phonic.patchBodies.push(body);
    phonic.prompt = body.system_prompt as string;
    phonic.welcome = body.welcome_message as string;
    phonic.agentTools = body.tools as string[];
    phonic.patched = true;
    return json(200, { success: true, version_number: phonic.patchBodies.length });
  }
  if (path === "/tools" && method === "POST") {
    if (url.searchParams.get("project") !== "main") return json(400, {});
    if (phonic.tools.has(body.name as string)) return json(409, {});
    phonic.tools.set(body.name as string, { ...body, id: `tool_${body.name as string}` });
    return json(201, {});
  }
  const toolPath = /^\/tools\/(.+)$/.exec(path);
  if (toolPath && method === "GET") {
    if (url.searchParams.get("project") !== "main") return json(404, {}); // another project: not found
    const t = phonic.tools.get(decodeURIComponent(toolPath[1]!));
    return t ? json(200, { tool: t }) : json(404, {});
  }
  if (toolPath && method === "PATCH") {
    const existing = [...phonic.tools.values()].find((t) => t.id === decodeURIComponent(toolPath[1]!));
    if (!existing) return json(404, {});
    phonic.toolPatches.push({ id: existing.id as string, body });
    phonic.tools.set(existing.name as string, { ...existing, ...body });
    return json(200, {});
  }
  return json(404, {});
}
const agentIdHolder = { id: "" };
vi.stubGlobal("fetch", fakeFetch);

type Member = { client: SupabaseClient; userId: string };
let t: SyntheticTenant;
let owner: Member;
let secret: string;
const userIds: string[] = [];
const as = (m: Member) => {
  h.client = m.client;
  h.jar.set("active_tenant", t.tenantId);
};

/** What the receptionist says to "free estimates?" right now, through the real knowledge route. */
async function say(): Promise<string> {
  const res = await knowledge(
    new Request("http://localhost/api/tools/knowledge", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${t.agentId}.${secret}` },
      body: JSON.stringify({ topic: "faq", question: "free estimates", lang: "en", call_info: { conversation_id: `pub-${randomUUID().slice(0, 12)}`, from_phone_number: "+15550100001" } }),
    }),
  );
  return ((await res.json()) as { say: string }).say;
}
async function setFacts(answer: string) {
  const rows = (await db.from("knowledge_versions").select("id, status, revision").eq("tenant_id", t.tenantId).in("status", ["draft", "published"])).data!;
  const draft = rows.find((r) => r.status === "draft");
  const baseId = ((draft ?? rows[0])?.id as string | undefined) ?? null;
  expect(await A.saveFaq({ tenantId: t.tenantId, id: "estimates", question: "Do you give free estimates?", answer, revision: (draft?.revision as number | undefined) ?? null, baseId })).toEqual({ ok: true });
  const d = (await db.from("knowledge_versions").select("id, revision").eq("tenant_id", t.tenantId).eq("status", "draft").single()).data!;
  expect(await A.publishKnowledge(t.tenantId, d.revision as number, d.id as string)).toEqual({ ok: true });
}
const marker = async () => (await db.from("agents").select("publishing_release_id").eq("id", t.agentId).single()).data!.publishing_release_id as string | null;
const published = async () => {
  const { data } = await db.from("agent_releases").select("id, config").eq("tenant_id", t.tenantId).eq("status", "published").single();
  return { id: data!.id as string, prompt: (data!.config as { agent: { system_prompt: string } }).agent.system_prompt };
};
const releaseCount = async () => (await db.from("agent_releases").select("id").eq("tenant_id", t.tenantId)).data!.length;
const view = async () => {
  const { data } = await db.from("tenants").select("name, timezone").eq("id", t.tenantId).single();
  return (await loadPublishView(t.tenantId, { name: data!.name as string, timezone: data!.timezone as string }))!;
};

beforeAll(async () => {
  t = await createTenant(db, "pub-act");
  agentIdHolder.id = t.providerAgentId;
  const m = await createMemberSession(db, t.tenantId, "owner");
  userIds.push(m.userId);
  owner = m;
  secret = randomBytes(24).toString("base64url");
  const cred = await db.rpc(SERVICE_RPC.toolCredentialRotate, { p_tenant_id: t.tenantId, p_agent_id: t.agentId, p_secret_hash: createHash("sha256").update(secret).digest("hex"), p_actor: m.userId });
  if (cred.error) throw cred.error;
  // What connect wrote: all of this business's tools, named for the agent, each with the header publish never sends.
  for (const def of allToolDefinitions("https://app.example.test")) {
    const tool = providerTool(def, t.agentId);
    phonic.tools.set(tool.name, { ...tool, id: `tool_${tool.name}`, endpoint_headers: { Authorization: `Bearer ${t.agentId}.${secret}` } });
  }
  as(owner);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await deleteTenant(db, t.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("publish and roll back through the real actions", () => {
  it("facts published in the dashboard are spoken only after Publish; what was approved is what was sent", async () => {
    await setFacts("First answer.");
    // No release yet: the published facts answer (the agent has nothing else to be consistent with).
    expect(await say()).toContain("First answer.");
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    // Publish creates no tool and sends no header: the tools connect wrote already match, so no tool is written at all.
    expect(phonic.log.some((l) => l.method === "POST" && l.path === "/tools")).toBe(false);
    expect(phonic.log.some((l) => l.method === "PATCH" && l.path.startsWith("/tools/"))).toBe(false);
    expect(phonic.log.filter((l) => l.method === "GET" && l.path.startsWith("/tools/")).every((l) => l.path.endsWith(t.agentId.replace(/-/g, "").slice(0, 12)))).toBe(true);
    expect(phonic.patchBodies).toHaveLength(1);
    expect(Object.keys(phonic.patchBodies[0]!)).not.toContain("template_variables");
    const live = await published();
    expect(phonic.prompt).toBe(live.prompt);
    expect(phonic.prompt).toContain("First answer.");
    expect(await marker()).toBeNull();
    expect(await view()).toMatchObject({ missing: null, unfinished: null, live: { version: 1 }, hasChanges: false });

    await setFacts("Second answer.");
    expect(await say()).toContain("First answer."); // published in the dashboard, not yet sent to callers
    expect(await view()).toMatchObject({ unfinished: null, hasChanges: true });
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(await say()).toContain("Second answer.");
    expect(phonic.prompt).toBe((await published()).prompt);
  });

  it("a failed publish is visible, keeps the previous facts for callers, and the retry sends the SAME release", async () => {
    await setFacts("Third answer.");
    const before = await releaseCount();
    phonic.failPatchAgent = 1;
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: false, code: "publish_failed" });
    const stuck = await marker();
    expect(stuck).not.toBeNull();
    expect(await view()).toMatchObject({ unfinished: "publish", live: null, hasChanges: true });
    expect(await say()).toContain("Second answer.");
    expect(await releaseCount()).toBe(before + 1);

    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect((await published()).id).toBe(stuck); // the same release id, not a new one
    expect(await releaseCount()).toBe(before + 1);
    expect(await marker()).toBeNull();
    expect(await say()).toContain("Third answer.");
    expect(phonic.prompt).toBe((await published()).prompt);
  });

  it("a crash after the agent PATCH (the read-back is lost) is visible and finishes on the next Publish", async () => {
    await setFacts("Fourth answer.");
    phonic.patched = false;
    phonic.failReadbackOnce = true;
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: false, code: "publish_failed" });
    // Phonic already holds the new prompt, the database still says the old release is published: the screen says so.
    expect(phonic.prompt).toContain("Fourth answer.");
    expect(await marker()).not.toBeNull();
    expect(await view()).toMatchObject({ unfinished: "publish", live: null });
    expect(await say()).toContain("Third answer.");
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(await marker()).toBeNull();
    expect(await say()).toContain("Fourth answer.");
    expect(phonic.prompt).toBe((await published()).prompt);
  });

  it("roll back restores the previous version and its facts", async () => {
    expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(await say()).toContain("Third answer.");
    expect(phonic.prompt).toContain("Third answer.");
    expect(phonic.prompt).toBe((await published()).prompt);
  });

  it("a failed roll back says so, a second Roll back sends the SAME marked release, and Publish sends the latest instead", async () => {
    const target = (await db.from("agent_releases").select("id, config").eq("tenant_id", t.tenantId).eq("status", "superseded").order("updated_at", { ascending: false }).limit(1).single()).data!;
    phonic.failPatchAgent = 1;
    expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: false, code: "rollback_failed" });
    expect(await marker()).toBe(target.id);
    expect(await view()).toMatchObject({ unfinished: "rollback", live: null, canRollBack: true });
    expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(phonic.prompt).toBe((target.config as { agent: { system_prompt: string } }).agent.system_prompt);
    expect((await published()).id).toBe(target.id);
    expect(await marker()).toBeNull();

    phonic.failPatchAgent = 1;
    expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: false, code: "rollback_failed" });
    // The screen's other action: Publish sends the latest version and puts everything right.
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(await marker()).toBeNull();
    expect(await say()).toContain("Fourth answer.");
    expect(phonic.prompt).toBe((await published()).prompt);
    expect(await view()).toMatchObject({ unfinished: null, hasChanges: false, canRollBack: true });
  });

  it("a failed read of the marked release's status stops the roll back: nothing is sent, the marker stays", async () => {
    const target = (await db.from("agent_releases").select("id").eq("tenant_id", t.tenantId).eq("status", "superseded").order("updated_at", { ascending: false }).limit(1).single()).data!;
    phonic.failPatchAgent = 1;
    expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: false, code: "rollback_failed" });
    expect(await marker()).toBe(target.id);
    const real = h.client as SupabaseClient;
    // Only the status read of agent_releases fails; every other read goes to the real database.
    h.client = new Proxy(real, {
      get: (o, k) => (k === "from" ? (table: string) => (table === "agent_releases" ? { select: (cols: string) => (cols === "status" ? { eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "boom" } }) }) }) }) } : o.from(table).select(cols)) } : o.from(table)) : Reflect.get(o, k)),
    });
    const patches = phonic.patchBodies.length;
    try {
      expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: false, code: "failed" });
    } finally {
      h.client = real;
    }
    expect(phonic.patchBodies).toHaveLength(patches);
    expect(await marker()).toBe(target.id);
    expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: true }); // finishes the roll back to the marked release
    expect(await marker()).toBeNull();
  });

  it("after an unfinished PUBLISH, Roll back sends the release still published in our records, not the older superseded one", async () => {
    await setFacts("Sixth answer.");
    const live = (await published()).id;
    phonic.failPatchAgent = 1;
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: false, code: "publish_failed" });
    expect(await view()).toMatchObject({ unfinished: "publish", canRollBack: true });
    phonic.patched = false;
    expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: true });
    expect((await published()).id).toBe(live);
    expect(phonic.prompt).toBe((await published()).prompt);
    expect(phonic.prompt).not.toContain("Sixth answer.");
    expect(await marker()).toBeNull();
    expect(await say()).toContain("Fourth answer.");
    // The release that did not finish is still approved, so the next Publish reuses it.
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(await say()).toContain("Sixth answer.");
  });

  it("a tool that differs is updated by id without its type", async () => {
    const leadName = providerToolName("lead", t.agentId);
    const lead = phonic.tools.get(leadName)!;
    phonic.tools.set(leadName, { ...lead, description: "An older description." });
    await setFacts("Seventh answer.");
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    const leadPatches = phonic.toolPatches.filter((p) => p.id === lead.id);
    expect(leadPatches).toHaveLength(1);
    expect(Object.keys(leadPatches[0]!.body)).not.toContain("type");
    expect(phonic.tools.get(leadName)!.description).toBe(lead.description);
  });

  it("a second environment's tool of the same name (another origin) stops the push before anything is written", async () => {
    await setFacts("Fifth answer.");
    const patches = phonic.patchBodies.length;
    const name = providerToolName("knowledge", t.agentId);
    const knowledgeTool = phonic.tools.get(name)!;
    phonic.tools.set(name, { ...knowledgeTool, endpoint_url: "https://staging.example.test/api/tools/knowledge" });
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: false, code: "tool_conflict" });
    expect(phonic.patchBodies).toHaveLength(patches);
    expect(await marker()).toBeNull();
    expect(await say()).toContain("Seventh answer.");
    phonic.tools.set(name, knowledgeTool);
  });

  it("a tool missing in Phonic refuses the publish with the repair message and writes nothing", async () => {
    await setFacts("Eighth answer.");
    const name = providerToolName("pricing", t.agentId);
    const pricing = phonic.tools.get(name)!;
    phonic.tools.delete(name);
    const patches = phonic.patchBodies.length;
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: false, code: "tool_missing" });
    expect(phonic.patchBodies).toHaveLength(patches);
    expect(phonic.log.some((l) => l.method === "POST" && l.path === "/tools")).toBe(false);
    expect(await marker()).toBeNull();
    expect(await say()).toContain("Seventh answer.");
    phonic.tools.set(name, pricing);
  });

  it("a {{ already in a published fact is caught before a release is made", async () => {
    const before = await releaseCount();
    const kv = (await db.from("knowledge_versions").select("id, content").eq("tenant_id", t.tenantId).eq("status", "published").single()).data!;
    const content = kv.content as { greeting: string };
    await db.from("knowledge_versions").update({ content: { ...content, greeting: "Hi {{name}}" } }).eq("id", kv.id);
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: false, code: "braces" });
    expect(await releaseCount()).toBe(before);
    await db.from("knowledge_versions").update({ content }).eq("id", kv.id);
  });

  it("an answer with {{ is refused where it is typed", async () => {
    expect(await A.saveFaq({ tenantId: t.tenantId, id: "x", question: "Hours?", answer: "Say {{system_time}}", revision: null, baseId: null })).toEqual({ ok: false, code: "braces" });
  });
});

describe("P60 live transfer, end to end", () => {
  const TN = () => providerToolName("transfer_to_team", t.agentId);
  const FRONT = "+14155550241";
  const CELL = "+14155550242";
  const setEmergency = async (escalateTo: "callback" | "transfer") => {
    const kv = (await db.from("knowledge_versions").select("id, content").eq("tenant_id", t.tenantId).eq("status", "published").single()).data!;
    const content = kv.content as { emergency: object };
    await db.from("knowledge_versions").update({ content: { ...content, emergency: { ...content.emergency, escalateTo } } }).eq("id", kv.id);
  };
  const note = async () => {
    const v = (await view()).transfer;
    return v && transferNote(v);
  };
  const phoneOnPhonic = () => (phonic.tools.get(TN()) as { phone_number?: string } | undefined)?.phone_number;

  it("no number, or a number with emergencies set to callback: no tool, no prompt line, and the page says why", async () => {
    await setFacts("Transfer base answer.");
    await setEmergency("transfer");
    expect(await note()).toBe("Live transfer is off: you have not set a transfer number.");
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(phonic.tools.has(TN())).toBe(false);
    expect(phonic.agentTools).not.toContain(TN());
    expect(phonic.prompt).not.toContain("transfer_to_team");

    expect(await A.saveTransfer({ tenantId: t.tenantId, label: "Front desk", phone: FRONT, expectedPhone: null })).toEqual({ ok: true });
    await setEmergency("callback");
    expect(await note()).toBe("Live transfer is off: emergencies are set to callback.");
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(phonic.tools.has(TN())).toBe(false);
    expect(phonic.prompt).not.toContain("transfer_to_team");
  });

  it("a number with emergencies set to transfer: Publish creates the built-in tool, lists it on the agent and the prompt names it", async () => {
    await setEmergency("transfer");
    expect(await view()).toMatchObject({ hasChanges: true });
    expect(await note()).toBe("Live transfer to Front desk starts when you publish.");
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(phonic.tools.get(TN())).toMatchObject({ type: "built_in_transfer_to_phone_number", phone_number: FRONT, on_transfer_no_answer: "return_to_assistant" });
    expect(JSON.stringify(phonic.tools.get(TN()))).not.toMatch(/endpoint|Bearer/);
    expect(phonic.agentTools).toContain(TN());
    expect(phonic.prompt).toContain(`then use ${TN()}`);
    expect(phonic.prompt).toBe((await published()).prompt);
    expect(await view()).toMatchObject({ hasChanges: false });
    expect(await note()).toBe("Live transfer is on, to Front desk.");
  });

  it("the number changed after publishing: the page says calls still go to the old one, shows unpublished changes, and a rollback to it is refused", async () => {
    expect(await A.saveTransfer({ tenantId: t.tenantId, label: "Cell", phone: CELL, expectedPhone: FRONT })).toEqual({ ok: true });
    expect(await view()).toMatchObject({ hasChanges: true, unfinished: null });
    expect(await note()).toBe("Calls still transfer to Front desk until you publish.");
    expect(phoneOnPhonic()).toBe(FRONT); // nothing was pushed by the save
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(phoneOnPhonic()).toBe(CELL);
    expect(await note()).toBe("Live transfer is on, to Cell.");
    // The previous release dials the old number: it is refused, nothing is sent, and callers still reach Cell.
    const patches = phonic.patchBodies.length;
    expect(await A.rollBackReceptionist(t.tenantId)).toEqual({ ok: false, code: "transfer_changed" });
    expect(phonic.patchBodies).toHaveLength(patches);
    expect(phoneOnPhonic()).toBe(CELL);
    expect(await marker()).toBeNull();
  });

  it("switched off after publishing: the page warns, shows unpublished changes, and Publish takes the tool off the agent", async () => {
    expect(await A.turnOffTransfer({ tenantId: t.tenantId, expectedPhone: CELL })).toEqual({ ok: true });
    expect(await view()).toMatchObject({ hasChanges: true });
    expect(await note()).toBe("Calls still transfer to Cell until you publish.");
    expect(phonic.agentTools).toContain(TN());
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(phonic.agentTools).not.toContain(TN());
    expect(phonic.prompt).not.toContain("transfer_to_team");
    expect(await note()).toBe("Live transfer is off: you have not set a transfer number.");
  });

  it("a number that is one of ours is never put in a release, and the page says it cannot be used", async () => {
    const ours = "+14155550243";
    expect(await A.saveTransfer({ tenantId: t.tenantId, label: "Desk", phone: ours, expectedPhone: null })).toEqual({ ok: true });
    await db.from("phone_numbers").insert({ tenant_id: t.tenantId, public_number: "+14155550244", forwarding_did: ours }); // it became one of ours after it was saved
    expect(await note()).toBe("Live transfer is off: that number cannot be used.");
    await setFacts("Our number answer.");
    expect(await A.publishReceptionist(t.tenantId)).toEqual({ ok: true });
    expect(phonic.agentTools).not.toContain(TN());
    expect(phonic.prompt).not.toContain("transfer_to_team");
    expect(JSON.stringify((await db.from("agent_releases").select("config").eq("tenant_id", t.tenantId).eq("status", "published").single()).data)).not.toContain(ours);
    await db.from("phone_numbers").delete().eq("tenant_id", t.tenantId);
  });

  it("tenant isolation: another business's compile and publish check never see this business's number", async () => {
    const other = await createTenant(db, "pub-act-other");
    const m = await createMemberSession(db, other.tenantId, "owner");
    userIds.push(m.userId);
    try {
      await db.from("knowledge_versions").insert({ tenant_id: other.tenantId, version: 1, status: "published", content: { ...emptyKnowledge(), emergency: { script: "", escalateTo: "transfer" } }, published_at: new Date().toISOString() });
      expect((await db.from("transfer_destinations").select("phone_e164").eq("tenant_id", t.tenantId).eq("active", true)).data).toHaveLength(1); // this business has one
      const deps = (await publishDeps())!;
      expect(await deps.transferDestination(other.tenantId)).toBeNull();
      expect(await deps.transferDestination(t.tenantId)).not.toBeNull();
      h.client = m.client;
      h.jar.set("active_tenant", other.tenantId);
      const ctx = await compileForTenant(other.tenantId, { name: "Other", timezone: "America/Chicago" });
      expect(ctx.error).toBeUndefined();
      if (!ctx.error) {
        expect(ctx.destination).toBeNull();
        expect(ctx.compile.transfer).toEqual({ destination: null, ourNumbers: [], tenantPublicNumbers: [] });
      }
    } finally {
      as(owner);
      await deleteTenant(db, other.tenantId);
    }
  });
});
