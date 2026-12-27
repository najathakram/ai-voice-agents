/**
 * S3 tool runtime against the local database, through the real route handlers (auth, language, idempotency,
 * fact and price answers). Synthetic tenants and numbers only (555-01xx). L-008: only this file's own rows
 * are asserted on.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { FIXED_LINES, SPANISH_REVIEW, spanishCanonical } from "@/modules/receptionist/fixed-lines";
import { RPC, SERVICE_RPC, type KnowledgeContent } from "@/modules/receptionist/types";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const { POST: knowledge } = await import("@/app/api/tools/knowledge/route");
const { POST: pricing } = await import("@/app/api/tools/pricing/route");
const { POST: lead } = await import("@/app/api/tools/lead/route");
const { POST: callback } = await import("@/app/api/tools/callback/route");
const { POST: emergency } = await import("@/app/api/tools/emergency/route");

const db = serviceClient();

// The Spanish fixed text is unreviewed, so by default no tool speaks it. A test that needs Spanish turns the
// review on (a named person and the matching hash) and it is restored after every test.
const savedReview = { ...SPANISH_REVIEW };
const reviewSpanish = () =>
  Object.assign(SPANISH_REVIEW, { reviewedBy: "Test Person", reviewedAt: "2026-12-12T00:00:00Z", sha256: sha256Hex(spanishCanonical()) });
afterEach(() => {
  Object.assign(SPANISH_REVIEW, savedReview);
});
const CALLER = "+15550100001";
const userIds: string[] = [];

interface Org {
  tenant: SyntheticTenant;
  owner: SupabaseClient;
  userId: string;
  secret: string;
}

async function makeOrg(label: string): Promise<Org> {
  const tenant = await createTenant(db, label);
  const s = await createMemberSession(db, tenant.tenantId, "owner");
  userIds.push(s.userId);
  const secret = randomBytes(24).toString("base64url");
  const { error } = await db.rpc(SERVICE_RPC.toolCredentialRotate, {
    p_tenant_id: tenant.tenantId,
    p_agent_id: tenant.agentId,
    p_secret_hash: createHash("sha256").update(secret).digest("hex"),
    p_actor: s.userId,
  });
  if (error) throw error;
  return { tenant, owner: s.client, userId: s.userId, secret };
}

const content = (about: string): KnowledgeContent => ({
  companyName: "Acme Plumbing (synthetic)",
  greeting: "Thanks for calling Acme.",
  recordingNotice: null,
  about,
  services: [{ id: "drains", name: "Drain cleaning", description: "We clear clogged drains.", offered: true }],
  serviceArea: { summary: "We serve Springfield.", zips: ["62701"] },
  faqs: [{ id: "estimates", question: "Do you give free estimates?", answer: "Yes, estimates are free." }],
  policies: [],
  emergency: { script: "", escalateTo: "callback" },
  neverSay: [],
});

async function rpcAs(org: Org, fn: string, args: Record<string, unknown>) {
  const { data, error } = await org.owner.rpc(fn, { p_tenant_id: org.tenant.tenantId, ...args });
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
}

const draftKeys = async (org: Org) => {
  const d = (await db.from("knowledge_versions").select("id, revision").eq("tenant_id", org.tenant.tenantId).eq("status", "draft").single()).data!;
  return { p_expected_revision: d.revision as number, p_expected_draft_id: d.id as string };
};

async function publish(org: Org, c: KnowledgeContent, reviewEs: Record<string, string> = {}) {
  await rpcAs(org, RPC.knowledgeDraftSave, { p_content: c });
  for (const [path, es] of Object.entries(reviewEs)) {
    const en = path === "about" ? c.about : path === "serviceArea.summary" ? c.serviceArea.summary : null;
    if (en === null) throw new Error("test helper only reviews about and serviceArea.summary");
    await rpcAs(org, RPC.knowledgeTranslationReview, { p_path: path, p_en_sha256: sha256Hex(en), p_es_text: es });
  }
  await rpcAs(org, RPC.knowledgePublish, await draftKeys(org));
}

async function rule(org: Org, over: Record<string, unknown>, approve: boolean) {
  const id = (await rpcAs(org, RPC.pricingRuleSave, {
    p_rule: {
      service_key: "drain",
      label: "Drain cleaning",
      unit: "visit",
      min_cents: 15000,
      max_cents: 45000,
      valid_from: "2020-01-01",
      ...over,
    },
  })) as string;
  if (approve) {
    const { updated_at } = (await db.from("pricing_rules").select("updated_at").eq("id", id).single()).data!;
    await rpcAs(org, RPC.pricingRuleApprove, { p_rule_id: id, p_expected_updated_at: updated_at });
  }
  return id;
}

interface Body {
  status: string;
  say: string;
  data: (Record<string, unknown> & { reason?: string }) | null;
}

async function call(
  handler: (r: Request) => Promise<Response>,
  org: Org,
  conversationId: string | null,
  params: Record<string, unknown> = {},
  opts: { secret?: string; from?: string | null } = {},
): Promise<{ http: number; text: string; body: Body | null }> {
  const callInfo = conversationId === null ? {} : { conversation_id: conversationId, from_phone_number: opts.from === undefined ? CALLER : opts.from };
  const res = await handler(
    new Request("http://localhost/api/tools/x", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${org.tenant.agentId}.${opts.secret ?? org.secret}` },
      body: JSON.stringify({ ...params, call_info: callInfo }),
    }),
  );
  const text = await res.text();
  return { http: res.status, text, body: text ? (JSON.parse(text) as Body) : null };
}

const conv = () => `tools-${randomUUID().slice(0, 12)}`;
const callRows = async (org: Org, conversationId: string) =>
  (await db.from("tool_calls").select("tool, lang, status, reason, request_key, duration_ms").eq("tenant_id", org.tenant.tenantId).eq("provider_conversation_id", conversationId)).data ?? [];

// The wrapper finishes its tool_calls row after the response is sent (after(); inline but not awaited outside a
// request). A test that reads the finished fields waits for them; if they never arrive the assertions still fail.
async function finishedRows(org: Org, conversationId: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const rows = await callRows(org, conversationId);
    if ((rows.length > 0 && rows.every((r) => r.status !== null)) || Date.now() > deadline) return rows;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

let a: Org;
let b: Org;

const ABOUT_A = "Tenant A is a family owned plumbing company.";
const ABOUT_B = "Tenant B sells nothing like that.";

beforeAll(async () => {
  a = await makeOrg("tools-a");
  b = await makeOrg("tools-b");
  await publish(a, content(ABOUT_A));
  await publish(b, content(ABOUT_B));
  await db.from("business_hours").insert([1, 2, 3, 4, 5].map((weekday) => ({ tenant_id: a.tenant.tenantId, weekday, opens: "08:00:00", closes: "17:00:00" })));
});

afterAll(async () => {
  if (a) await deleteTenant(db, a.tenant.tenantId);
  if (b) await deleteTenant(db, b.tenant.tenantId);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("auth", () => {
  it("a wrong secret, a missing header and another agent's id are 401 with an empty body", async () => {
    const wrong = await call(knowledge, a, conv(), { topic: "about", lang: "en" }, { secret: "wrong" });
    expect(wrong.http).toBe(401);
    expect(wrong.text).toBe("");
    const none = await knowledge(new Request("http://localhost/api/tools/knowledge", { method: "POST", body: "{}" }));
    expect(none.status).toBe(401);
    const crossed = await knowledge(
      new Request("http://localhost/api/tools/knowledge", {
        method: "POST",
        headers: { authorization: `Bearer ${b.tenant.agentId}.${a.secret}` },
        body: JSON.stringify({ topic: "about", lang: "en", call_info: { conversation_id: conv() } }),
      }),
    );
    expect(crossed.status).toBe(401);
  });

  it("the old secret fails after a rotation and the new one works", async () => {
    const org = await makeOrg("tools-rot");
    try {
      const fresh = randomBytes(24).toString("base64url");
      await db.rpc(SERVICE_RPC.toolCredentialRotate, {
        p_tenant_id: org.tenant.tenantId,
        p_agent_id: org.tenant.agentId,
        p_secret_hash: createHash("sha256").update(fresh).digest("hex"),
        p_actor: org.userId,
      });
      expect((await call(knowledge, org, conv(), { topic: "about", lang: "en" })).http).toBe(401);
      expect((await call(knowledge, org, conv(), { topic: "about", lang: "en" }, { secret: fresh })).http).toBe(200);
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });
});

describe("knowledge", () => {
  it("draft facts are not served, only the published version", async () => {
    const org = await makeOrg("tools-draft");
    try {
      await publish(org, content("Published about text."));
      await rpcAs(org, RPC.knowledgeDraftSave, { p_content: content("Draft about text that is not live.") });
      const r = await call(knowledge, org, conv(), { topic: "about", lang: "en" });
      expect(r.body?.status).toBe("ok");
      expect(r.body?.say).toContain("Published about text.");
      expect(r.text).not.toContain("Draft about text");
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });

  it("answers from the tenant's own published version", async () => {
    const r = await call(knowledge, a, conv(), { topic: "faq", question: "are estimates free", lang: "en" });
    expect(r.body).toMatchObject({ status: "ok", say: "Yes, estimates are free." });
  });

  it("without lang it answers English and records lang_missing", async () => {
    const id = conv();
    const r = await call(knowledge, a, id, { topic: "about" });
    expect(r.body).toMatchObject({ status: "ok", say: ABOUT_A });
    const rows = await finishedRows(a, id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lang: "en", reason: "lang_missing", status: "ok" });
    expect(rows[0]!.duration_ms).not.toBeNull();
  });

  it("lang fr is needs_info and writes nothing", async () => {
    const id = conv();
    const r = await call(knowledge, a, id, { topic: "about", lang: "fr" });
    expect(r.body?.status).toBe("needs_info");
    expect(r.body?.data?.reason).toBe("bad_lang");
    expect(await callRows(a, id)).toHaveLength(0);
  });

  it("es never returns English text: no reviewed Spanish is unavailable, no_translation", async () => {
    const r = await call(knowledge, a, conv(), { topic: "about", lang: "es" });
    expect(r.body?.status).toBe("unavailable");
    expect(r.body?.data?.reason).toBe("no_translation");
    expect(r.body?.say).toBe(FIXED_LINES.fallback.en);
    expect(r.text).not.toContain("family owned");
  });

  it("es serves the reviewed Spanish bound to the current English", async () => {
    reviewSpanish();
    const org = await makeOrg("tools-es");
    try {
      await publish(org, content("We fix drains fast."), { about: "Arreglamos drenajes rápido." });
      const r = await call(knowledge, org, conv(), { topic: "about", lang: "es" });
      expect(r.body).toMatchObject({ status: "ok", say: "Arreglamos drenajes rápido." });
      // A new English text with no new review: the old Spanish is stale and is not served.
      await rpcAs(org, RPC.knowledgeDraftSave, { p_content: content("We fix drains and pipes.") });
      await rpcAs(org, RPC.knowledgePublish, await draftKeys(org));
      const stale = await call(knowledge, org, conv(), { topic: "about", lang: "es" });
      expect(stale.body?.data?.reason).toBe("no_translation");
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });

  it("after an es call, a call with lang en or missing is served es (sticky)", async () => {
    reviewSpanish();
    const id = conv();
    expect((await call(knowledge, a, id, { topic: "about", lang: "es" })).body?.data?.reason).toBe("no_translation");
    const en = await call(knowledge, a, id, { topic: "about", lang: "en" });
    expect(en.body?.say).toBe(FIXED_LINES.fallback.es);
    expect(en.text).not.toContain("family owned");
    const missing = await call(knowledge, a, id, { topic: "faq", question: "free estimates" });
    expect(missing.body?.data?.reason).toBe("no_translation");
    const hours = await call(knowledge, a, id, { topic: "hours", question: "Monday", lang: "en" });
    expect(hours.body?.say).toMatch(/^(Abrimos|Cerramos)/);
    const rows = await callRows(a, id);
    expect(rows.every((r) => r.lang === "es")).toBe(true);
  });

  it("another conversation is not made Spanish by this one", async () => {
    const r = await call(knowledge, a, conv(), { topic: "about", lang: "en" });
    expect(r.body?.say).toBe(ABOUT_A);
  });

  it("hours come from business_hours in the asked language", async () => {
    reviewSpanish();
    const en = await call(knowledge, a, conv(), { topic: "hours", question: "are you open Monday", lang: "en" });
    expect(en.body).toMatchObject({ status: "ok", say: "We're open Monday from 8 am to 5 pm." });
    const sunday = await call(knowledge, a, conv(), { topic: "hours", question: "open on Sunday", lang: "es" });
    expect(sunday.body?.say).toBe("Cerramos el domingo.");
  });

  it("tenant A's key never gets tenant B's published fact", async () => {
    const r = await call(knowledge, a, conv(), { topic: "about", lang: "en" });
    expect(r.text).not.toContain("Tenant B");
    const org = await makeOrg("tools-empty-kb");
    try {
      const none = await call(knowledge, org, conv(), { topic: "about", lang: "en" });
      expect(none.body).toMatchObject({ status: "unavailable", say: FIXED_LINES.fallback.en });
      expect(none.body?.data?.reason).toBe("no_match");
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });
});

describe("pricing", () => {
  it("an unapproved price is unavailable and says no number", async () => {
    const org = await makeOrg("tools-price1");
    try {
      await rule(org, {}, false);
      const r = await call(pricing, org, conv(), { service_key: "Drain cleaning", lang: "en" });
      expect(r.body).toMatchObject({ status: "unavailable", say: FIXED_LINES.price_estimator.en });
      expect(r.body?.data?.reason).toBe("no_rule"); // a draft is not read at all
      expect(r.text).not.toMatch(/\d{3}/);
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });

  it("an approved price is spoken from the template, never rounded", async () => {
    const org = await makeOrg("tools-price2");
    try {
      await rule(org, { min_cents: 19999, max_cents: 45000 }, true);
      const en = await call(pricing, org, conv(), { service_key: "Drain cleaning", lang: "en" });
      expect(en.body?.say).toBe("For Drain cleaning, it's 199 dollars and 99 cents to 450 dollars a visit.");
      const none = await call(pricing, org, conv(), { service_key: "roof", lang: "en" });
      expect(none.body?.data?.reason).toBe("no_rule");
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });

  it("a discount or price match ask is discount_request, with no number", async () => {
    const org = await makeOrg("tools-price3");
    try {
      await rule(org, {}, true);
      for (const ask of ["discount", "price_match"]) {
        const r = await call(pricing, org, conv(), { service_key: "Drain cleaning", ask, lang: "en" });
        expect(r.body).toMatchObject({ status: "unavailable", say: FIXED_LINES.price_estimator.en });
        expect(r.body?.data?.reason).toBe("discount_request");
      }
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });

  it("a quantity outside the rule is out_of_bounds and an expired rule is not quoted", async () => {
    const org = await makeOrg("tools-price4");
    try {
      await rule(org, { service_key: "slab", label: "Slab work", unit: "sq_ft", min_cents: 400, max_cents: 600, min_quantity: 10, max_quantity: 100 }, true);
      await rule(org, { service_key: "old", label: "Old service", valid_from: "2020-01-01", valid_to: "2020-12-31" }, true);
      expect((await call(pricing, org, conv(), { service_key: "Slab work", quantity: 500, lang: "en" })).body?.data?.reason).toBe("out_of_bounds");
      const ok = await call(pricing, org, conv(), { service_key: "Slab work", quantity: 50, lang: "en" });
      expect(ok.body?.say).toBe("For Slab work, it's 4 to 6 dollars a square foot.");
      expect((await call(pricing, org, conv(), { service_key: "Old service", lang: "en" })).body?.data?.reason).toBe("no_rule") // an expired rule is not read;
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });

  it("es pricing with assumptions but null assumptions_es is no_translation, and serves once it is set", async () => {
    reviewSpanish();
    const org = await makeOrg("tools-price5");
    try {
      await rule(org, { label_es: "Limpieza de drenajes", assumptions: "a standard drain" }, true);
      const r = await call(pricing, org, conv(), { service_key: "Drain cleaning", lang: "es" });
      expect(r.body?.status).toBe("unavailable");
      expect(r.body?.data?.reason).toBe("no_translation");
      expect(r.text).not.toContain("standard drain");
      await rule(org, { service_key: "pipe", label: "Pipe repair", label_es: "Tubería", assumptions: "a standard pipe", assumptions_es: "una tubería estándar" }, true);
      const ok = await call(pricing, org, conv(), { service_key: "Pipe repair", lang: "es" });
      expect(ok.body?.say).toBe("Para Tubería, cuesta de 150 a 450 dólares por visita. Una tubería estándar.");
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });
});

describe("emergency", () => {
  it("until Spanish is reviewed, no lang and es both say the English line only", async () => {
    expect((await call(emergency, a, conv(), { kind: "gas" })).body?.say).toBe(FIXED_LINES.safety_gas.en);
    expect((await call(emergency, a, conv(), { kind: "gas", lang: "es" })).body?.say).toBe(FIXED_LINES.safety_gas.en);
  });

  it("once Spanish is reviewed, without lang it says both fixed lines, English first", async () => {
    reviewSpanish();
    const r = await call(emergency, a, conv(), { kind: "gas" });
    expect(r.body?.status).toBe("ok");
    expect(r.body?.say).toBe(`${FIXED_LINES.safety_gas.en} ${FIXED_LINES.safety_gas.es}`);
  });

  it("with lang it says that language only; a bad lang still gets the safety line", async () => {
    reviewSpanish();
    expect((await call(emergency, a, conv(), { kind: "carbon_monoxide", lang: "es" })).body?.say).toBe(FIXED_LINES.safety_co.es);
    expect((await call(emergency, a, conv(), { kind: "gas", lang: "en" })).body?.say).toBe(FIXED_LINES.safety_gas.en);
    const bad = await call(emergency, a, conv(), { kind: "gas", lang: "fr" });
    expect(bad.body?.status).toBe("ok");
    expect(bad.body?.say).toContain(FIXED_LINES.safety_gas.en);
  });

  it("the say comes from the approved release snapshot, not the current constant", async () => {
    const org = await makeOrg("tools-snap");
    try {
      await publish(org, content("Snapshot tenant."));
      const { data: kv } = await db.from("knowledge_versions").select("id").eq("tenant_id", org.tenant.tenantId).eq("status", "published").single();
      reviewSpanish();
      const snapshot = {
        lines: { safety_gas: { en: "SNAPSHOT gas line en.", es: "SNAPSHOT gas line es." } },
        review: { reviewedBy: SPANISH_REVIEW.reviewedBy, sha256: SPANISH_REVIEW.sha256 },
      };
      const { data: relId, error } = await db.rpc(SERVICE_RPC.agentReleaseCreate, {
        p_tenant_id: org.tenant.tenantId,
        p_agent_id: org.tenant.agentId,
        p_knowledge_version_id: kv!.id,
        p_config: {},
        p_fixed_lines_sha256: sha256Hex(JSON.stringify(snapshot)),
        p_fixed_lines: snapshot,
        p_spanish_coverage: { ready: 0, total: 0, missingCore: [] },
        p_additional_languages: [],
      });
      expect(error).toBeNull();
      // A release that is only pending or approved is not the snapshot source.
      expect((await call(emergency, org, conv(), { kind: "gas", lang: "en" })).body?.say).toBe(FIXED_LINES.safety_gas.en);
      await rpcAs(org, RPC.agentReleaseApprove, { p_release_id: relId });
      expect((await call(emergency, org, conv(), { kind: "gas", lang: "en" })).body?.say).toBe(FIXED_LINES.safety_gas.en);
      const published = await db.from("agent_releases").update({ status: "published" }).eq("id", relId).eq("tenant_id", org.tenant.tenantId);
      expect(published.error).toBeNull();
      expect((await call(emergency, org, conv(), { kind: "gas", lang: "en" })).body?.say).toBe("SNAPSHOT gas line en.");
      expect((await call(emergency, org, conv(), { kind: "gas", lang: "es" })).body?.say).toBe(FIXED_LINES.safety_gas.es); // Spanish is the reviewed constant, never snapshot text
      // A kind the snapshot does not carry falls back to the current constant.
      expect((await call(emergency, org, conv(), { kind: "carbon_monoxide", lang: "en" })).body?.say).toBe(FIXED_LINES.safety_co.en);
    } finally {
      await deleteTenant(db, org.tenant.tenantId);
    }
  });

  it("records one urgent intent per conversation and reason", async () => {
    const id = conv();
    await call(emergency, a, id, { kind: "gas", lang: "en", request_key: "one" });
    await call(emergency, a, id, { kind: "gas", lang: "en", request_key: "two" });
    await call(emergency, a, id, { kind: "carbon_monoxide", lang: "en", request_key: "three" });
    const { data } = await db.from("conversation_intents").select("reason").eq("tenant_id", a.tenant.tenantId).eq("provider_conversation_id", id).eq("kind", "urgent");
    expect((data ?? []).map((r) => r.reason).sort()).toEqual(["carbon_monoxide", "gas_smell"]);
  });
});

describe("lead and callback", () => {
  const leadsOf = async (org: Org, id: string) =>
    (await db.from("leads").select("id, scope, timeline").eq("tenant_id", org.tenant.tenantId).eq("source_conversation_id", id)).data ?? [];

  it("lead without call_info.conversation_id is an error and writes nothing", async () => {
    const before = (await db.from("tool_calls").select("id", { count: "exact", head: true }).eq("tenant_id", a.tenant.tenantId)).count;
    const r = await call(lead, a, null, { caller_name: "Pat", lang: "en" });
    expect(r.body?.status).toBe("error");
    const after = (await db.from("tool_calls").select("id", { count: "exact", head: true }).eq("tenant_id", a.tenant.tenantId)).count;
    expect(after).toBe(before);
    const empty = await call(lead, a, "", { caller_name: "Pat", lang: "en" });
    expect(empty.body?.status).toBe("error");
    expect((await db.from("leads").select("id").eq("tenant_id", a.tenant.tenantId).eq("source_conversation_id", "")).data).toHaveLength(0);
  });

  it("two concurrent lead calls with different request keys make one lead", async () => {
    const id = conv();
    const [x, y] = await Promise.all([
      call(lead, a, id, { caller_name: "Pat", scope: "leaky tap", lang: "en", request_key: "k1" }),
      call(lead, a, id, { caller_name: "Pat", timeline: "this week", lang: "en", request_key: "k2" }),
    ]);
    expect(x.body?.status).toBe("ok");
    expect(y.body?.status).toBe("ok");
    expect(await leadsOf(a, id)).toHaveLength(1);
  });

  it("the same request_key returns the stored answer and does not run again", async () => {
    const id = conv();
    const first = await call(lead, a, id, { caller_name: "Pat", scope: "first scope", lang: "en", request_key: "same" });
    const second = await call(lead, a, id, { caller_name: "Pat", scope: "second scope", lang: "en", request_key: "same" });
    expect(second.body).toEqual(first.body);
    const rows = (await callRows(a, id)).filter((r) => r.tool === "lead");
    expect(rows).toHaveLength(1);
    expect((await leadsOf(a, id))[0]!.scope).toBe("first scope");
  });

  it("a later call never erases a value with null", async () => {
    const id = conv();
    await call(lead, a, id, { scope: "leaky tap", lang: "en", request_key: "a" });
    await call(lead, a, id, { timeline: "this week", lang: "en", request_key: "b" });
    await call(lead, a, id, { caller_name: "Pat", lang: "en", request_key: "c" });
    const row = (await leadsOf(a, id))[0]!;
    expect(row.scope).toBe("leaky tap");
    expect(row.timeline).toBe("this week");
  });

  it("withheld caller id and no number is needs_info with the number question, and no lead", async () => {
    const id = conv();
    const r = await call(lead, a, id, { caller_name: "Pat", lang: "en" }, { from: "anonymous" });
    expect(r.body).toMatchObject({ status: "needs_info", say: FIXED_LINES.need_number.en });
    expect(await leadsOf(a, id)).toHaveLength(0);
    const withNumber = await call(lead, a, id, { caller_name: "Pat", callback_number: "(555) 010-0099", lang: "en", request_key: "again" }, { from: "anonymous" });
    expect(withNumber.body?.status).toBe("ok");
    expect(await leadsOf(a, id)).toHaveLength(1);
  });

  it("Q174: a callback saves the caller's name, and a later one without a name keeps it", async () => {
    const id = conv();
    await call(callback, a, id, { reason: "leak", caller_name: "Test Caller", lang: "en" }, { from: "+15550100077" });
    await call(callback, a, id, { reason: "leak", best_time: "after 4", lang: "en" }, { from: "+15550100077" });
    const { data } = await db.from("leads").select("contacts(name)").eq("tenant_id", a.tenant.tenantId).eq("source_conversation_id", id);
    expect(data).toEqual([{ contacts: { name: "Test Caller" } }]);
  });

  it("callback records one intent, answers in the served language, and asks for a number when withheld", async () => {
    const id = conv();
    const r = await call(callback, a, id, { reason: "wants a quote", best_time: "after 3", lang: "es" });
    expect(r.body).toMatchObject({ status: "ok", say: FIXED_LINES.callback_saved.en });
    const { data } = await db.from("conversation_intents").select("reason, best_time, callback_e164").eq("tenant_id", a.tenant.tenantId).eq("provider_conversation_id", id).eq("kind", "callback");
    // Only a number the caller spoke is stored on the request (Q148); the customer is still the caller id's.
    expect(data).toEqual([{ reason: "wants a quote", best_time: "after 3", callback_e164: null }]);

    const other = conv();
    const withheld = await call(callback, a, other, { reason: "call me", lang: "en" }, { from: "anonymous" });
    expect(withheld.body).toMatchObject({ status: "needs_info", say: FIXED_LINES.need_number.en });
    expect((await db.from("conversation_intents").select("id").eq("tenant_id", a.tenant.tenantId).eq("provider_conversation_id", other)).data).toHaveLength(0);
  });

  it("callback files the job on the caller id's customer; a spoken number is only the callback number (L-081)", async () => {
    const id = conv();
    const spoken = "+15550100098";
    // The spoken number belongs to another customer of the same business.
    const { error: seedError } = await db.from("contacts").insert({ tenant_id: a.tenant.tenantId, phone_e164: spoken, name: "Other Customer" });
    expect(seedError).toBeNull();
    const r = await call(callback, a, id, { reason: "wants a quote", callback_number: "(555) 010-0098", lang: "en" });
    expect(r.body?.status).toBe("ok");
    const job = (await db.from("leads").select("contact_id").eq("tenant_id", a.tenant.tenantId).eq("source_conversation_id", id)).data ?? [];
    expect(job).toHaveLength(1);
    const owner = (await db.from("contacts").select("phone_e164, name").eq("id", job[0]!.contact_id).single()).data;
    expect(owner).toMatchObject({ phone_e164: CALLER });
    expect(owner?.name).not.toBe("Other Customer");
    const { data } = await db.from("conversation_intents").select("callback_e164").eq("tenant_id", a.tenant.tenantId).eq("provider_conversation_id", id).eq("kind", "callback");
    expect(data).toEqual([{ callback_e164: spoken }]);
  });

  it("callback: a later request without a number keeps the one asked for, and a new number wins (Q148)", async () => {
    const id = conv();
    const request = async () =>
      (await db.from("conversation_intents").select("best_time, callback_e164").eq("tenant_id", a.tenant.tenantId).eq("provider_conversation_id", id).eq("kind", "callback").single()).data;
    expect((await call(callback, a, id, { reason: "quote", callback_number: "(555) 010-0098" })).body?.status).toBe("ok");
    expect((await call(callback, a, id, { reason: "quote", best_time: "after 4" })).body?.status).toBe("ok");
    expect(await request()).toEqual({ best_time: "after 4", callback_e164: "+15550100098" });
    expect((await call(callback, a, id, { reason: "quote", callback_number: "(555) 010-0097" })).body?.status).toBe("ok");
    expect(await request()).toEqual({ best_time: "after 4", callback_e164: "+15550100097" });
  });

  it("tenant B's intents and leads for the same conversation id stay in tenant B", async () => {
    const id = conv();
    await call(lead, a, id, { scope: "A job", lang: "en" });
    expect(await leadsOf(b, id)).toHaveLength(0);
  });
});
