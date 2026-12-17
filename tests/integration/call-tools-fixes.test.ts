/**
 * Q50, Q52, Q53, Q57 through the real tool routes and the real inbox path, on the local database. Synthetic tenants and
 * 555-01xx numbers only. Every row is this file's own (L-008). The only injected fault is a failing service-role RPC.
 */
import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { queryCallsPage, queryLast7, queryToday } from "@/modules/calls/queries";
import { uniqueServiceKey } from "@/modules/pricing/service-key";
import { needReason } from "@/modules/calls/triage";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { RPC, SERVICE_RPC } from "@/modules/receptionist/types";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";

const faults = vi.hoisted(() => ({ failRpc: new Set<string>(), failOnce: new Set<string>() }));
vi.mock("@/server/supabase-admin", async (original) => {
  const real = await original<typeof import("@/server/supabase-admin")>();
  return {
    ...real,
    createServiceClient: () =>
      new Proxy(real.createServiceClient(), {
        get(target, prop, receiver) {
          if (prop !== "rpc") return Reflect.get(target, prop, receiver);
          return (fn: string, args?: Record<string, unknown>) => {
            if (faults.failRpc.has(fn) || faults.failOnce.delete(fn)) return Promise.resolve({ data: null, error: { message: "injected", code: "XX000" } });
            return target.rpc(fn, args);
          };
        },
      }),
  };
});

const { POST: emergency } = await import("@/app/api/tools/emergency/route");
const { POST: pricing } = await import("@/app/api/tools/pricing/route");
const { POST: callback } = await import("@/app/api/tools/callback/route");
const { POST: lead } = await import("@/app/api/tools/lead/route");

const db = serviceClient();
const CALLER = "+15550100071";
const tenants: SyntheticTenant[] = [];

interface Org {
  tenant: SyntheticTenant;
  owner: SupabaseClient;
  userId: string;
  secret: string;
}
async function makeOrg(label: string): Promise<Org> {
  const tenant = await createTenant(db, label);
  tenants.push(tenant);
  const s = await createMemberSession(db, tenant.tenantId, "owner");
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

interface Body {
  status: string;
  say: string;
  data: (Record<string, unknown> & { reason?: string; services?: string[] }) | null;
}
async function post(handler: (r: Request) => Promise<Response>, org: Org, conv: string, params: Record<string, unknown> = {}): Promise<Body> {
  const res = await handler(
    new Request("http://localhost/api/tools/x", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${org.tenant.agentId}.${org.secret}` },
      body: JSON.stringify({ lang: "en", ...params, call_info: { conversation_id: conv, from_phone_number: CALLER } }),
    }),
  );
  return (await res.json()) as Body;
}

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

const conv = conversationId; // the post-call envelope wants the provider's id shape
const eventsOf = async (org: Org, kind: string, c?: string) => {
  let q = db.from("notification_events").select("id, subject_id, reason, urgent, phone_e164, provider_conversation_id").eq("tenant_id", org.tenant.tenantId).eq("kind", kind);
  if (c) q = q.eq("provider_conversation_id", c);
  return (await q).data ?? [];
};
const urgentEvents = (org: Org, c: string) => eventsOf(org, "urgent_call", c);

async function ingest(org: Org, c: string): Promise<string> {
  const body = JSON.stringify(endedPayload({ conversationId: c, agentId: org.tenant.providerAgentId, projectId: org.tenant.providerProjectId, from: CALLER }));
  expect((await ingestPhonicWebhook(body, signedHeaders(body, process.env.PHONIC_WEBHOOK_SECRET!))).status).toBe(200);
  for (let i = 0; i < 10; i += 1) if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) break;
  const { data } = await db.from("calls").select("id").eq("tenant_id", org.tenant.tenantId).eq("provider_conversation_id", c).single();
  return data!.id as string;
}

const rule = async (org: Org, over: Record<string, unknown>, approve = true) => {
  const { data, error } = await org.owner.rpc(RPC.pricingRuleSave, {
    p_tenant_id: org.tenant.tenantId,
    p_rule: { service_key: "gutter-cleaning", label: "Gutter cleaning", unit: "visit", min_cents: 15000, max_cents: 30000, valid_from: "2020-01-01", ...over },
  });
  if (error) throw new Error(error.message);
  if (approve) {
    const { updated_at } = (await db.from("pricing_rules").select("updated_at").eq("id", data).single()).data!;
    const r = await org.owner.rpc(RPC.pricingRuleApprove, { p_tenant_id: org.tenant.tenantId, p_rule_id: data, p_expected_updated_at: updated_at });
    if (r.error) throw new Error(r.error.message);
  }
  return data as string;
};


let a: Org;
beforeAll(async () => {
  a = await makeOrg("r1-a");
});
afterEach(() => {
  faults.failRpc.clear();
  faults.failOnce.clear();
  vi.restoreAllMocks();
});
afterAll(async () => {
  for (const t of tenants) await deleteTenant(db, t.tenantId);
});

describe("Q50: an emergency alerts the owner", () => {
  it("the tool raises ONE alert at the moment of the call, however often it runs", async () => {
    const c = conv();
    const first = await post(emergency, a, c, { kind: "gas" });
    expect(first).toMatchObject({ status: "ok", say: FIXED_LINES.safety_gas.en });
    await post(emergency, a, c, { kind: "gas" });
    await post(emergency, a, c, { kind: "gas", lang: "en" });
    const events = await until(() => urgentEvents(a, c), (e) => e.length >= 1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: "gas_smell", urgent: true, phone_e164: CALLER, subject_id: null });
    const bells = await db.from("notifications").select("user_id").eq("tenant_id", a.tenant.tenantId).eq("event_id", events[0]!.id);
    expect(bells.data).toEqual([{ user_id: a.userId }]);
  });

  it("ingest alone raises it when the tool never did, and attaches the call", async () => {
    const c = conv();
    await db.rpc(SERVICE_RPC.urgentIntent, { p_tenant_id: a.tenant.tenantId, p_conversation_id: c, p_reason: "carbon_monoxide" });
    expect(await urgentEvents(a, c)).toEqual([]);
    const callId = await ingest(a, c);
    const events = await urgentEvents(a, c);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: "carbon_monoxide", subject_id: callId, phone_e164: CALLER });
    await db.rpc(SERVICE_RPC.linkConversationArtifacts, { p_tenant_id: a.tenant.tenantId, p_call_id: callId }); // a repeated run changes nothing
    expect(await urgentEvents(a, c)).toHaveLength(1);
  });

  it("tool first, then ingest: still one alert, now attached to the call", async () => {
    const c = conv();
    await post(emergency, a, c, { kind: "gas" });
    await until(() => urgentEvents(a, c), (e) => e.length === 1);
    const callId = await ingest(a, c);
    const events = await urgentEvents(a, c);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ subject_id: callId });
  });

  it("ingest first, then the tool: still one alert", async () => {
    const c = conv();
    await db.rpc(SERVICE_RPC.urgentIntent, { p_tenant_id: a.tenant.tenantId, p_conversation_id: c, p_reason: "gas_smell" });
    const callId = await ingest(a, c);
    await post(emergency, a, c, { kind: "gas" });
    await new Promise((r) => setTimeout(r, 300));
    const events = await urgentEvents(a, c);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ subject_id: callId });
  });

  it("an alert that cannot be recorded never changes the spoken line; ingest still raises it; the log has a fixed code only", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.map(String).join(" ")));
    faults.failRpc.add("notify_urgent_call_service");
    const c = conv();
    const said = await post(emergency, a, c, { kind: "carbon_monoxide" });
    expect(said).toMatchObject({ status: "ok", say: FIXED_LINES.safety_co.en });
    await new Promise((r) => setTimeout(r, 300));
    expect(await urgentEvents(a, c)).toEqual([]);
    expect(errors.some((e) => e === "tool_urgent_alert_failed")).toBe(true);
    expect(errors.join(" ")).not.toMatch(/injected|\+1555|XX000/);
    faults.failRpc.clear();
    const callId = await ingest(a, c);
    const events = await urgentEvents(a, c);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ reason: "carbon_monoxide", subject_id: callId });
  });

  it("the text switch and the email path work for it", async () => {
    const b = await makeOrg("r1-b");
    const phone = `+1555019${String(Math.floor(Math.random() * 9000) + 1000)}`;
    ownerSql(`insert into public.member_text_phones (tenant_id, user_id, phone_e164, state, verified_at) values ('${b.tenant.tenantId}', '${b.userId}', '${phone}', 'verified', now())`);
    const c = conv();
    // Owners default to email and text when a verified phone exists.
    await post(emergency, b, c, { kind: "gas" });
    const [e1] = await until(() => urgentEvents(b, c), (e) => e.length === 1);
    const channels = async (eventId: string) => {
      const notes = (await db.from("notifications").select("id").eq("tenant_id", b.tenant.tenantId).eq("event_id", eventId)).data ?? [];
      return ((await db.from("notification_deliveries").select("channel").eq("tenant_id", b.tenant.tenantId).in("notification_id", notes.map((n) => n.id))).data ?? []).map((d) => d.channel).sort();
    };
    expect(await channels(e1!.id)).toEqual(["email", "sms"]);
    // "Text me about urgent calls" off: the next alert goes by email only.
    expect((await b.owner.rpc("notification_pref_set", { p_tenant_id: b.tenant.tenantId, p_kind: "urgent_call", p_email: null, p_sms: false })).data).toMatchObject({ ok: true });
    const c2 = conv();
    await post(emergency, b, c2, { kind: "other" });
    const [e2] = await until(() => urgentEvents(b, c2), (e) => e.length === 1);
    expect(await channels(e2!.id)).toEqual(["email"]);
  });
});

describe("Q50: an urgent call needs a person, and every screen agrees", () => {
  it("shows in needs you on Today, Calls and the strip until it is handled, in the words the screens use", async () => {
    const o = await makeOrg("r1-count");
    const c = conv();
    // The caller was also given a price, so the call is "info only": nothing but the urgency makes it need a person.
    await rule(o, {});
    expect((await post(pricing, o, c, { service_key: "gutter-cleaning" })).status).toBe("ok");
    await until(async () => (await db.from("tool_calls").select("status").eq("tenant_id", o.tenant.tenantId).eq("provider_conversation_id", c).single()).data?.status, (st) => st === "ok");
    await db.rpc(SERVICE_RPC.urgentIntent, { p_tenant_id: o.tenant.tenantId, p_conversation_id: c, p_reason: "gas_smell" });
    const callId = await ingest(o, c);
    const row = (await db.from("calls").select("urgency, status, disposition, follow_up_status").eq("id", callId).single()).data!;
    expect(row).toMatchObject({ urgency: "urgent", status: "completed", disposition: "info_only", follow_up_status: "none" });

    const today = await queryToday(o.owner, o.tenant.tenantId, { tab: "needs" });
    const calls = await queryCallsPage(o.owner, o.tenant.tenantId, { outcome: "needs" });
    const strip = await queryLast7(o.owner, o.tenant.tenantId);
    expect(today.needsCount).toBe(1);
    expect(today.items.map((i) => i.id)).toEqual([callId]);
    expect(calls.items.map((i) => i.id)).toEqual([callId]);
    expect(strip.needsYou).toBe(1);
    expect(needReason(today.items[0]!)).toBe("urgent");
    const handled = await queryToday(o.owner, o.tenant.tenantId, { tab: "handled" });
    expect(handled.items).toEqual([]);

    // Someone handles it: it leaves every list together.
    expect((await o.owner.rpc("set_follow_up_status", { p_tenant_id: o.tenant.tenantId, p_call_id: callId, p_status: "done" })).data).toBe(true);
    expect((await queryToday(o.owner, o.tenant.tenantId, { tab: "needs" })).needsCount).toBe(0);
    expect((await queryCallsPage(o.owner, o.tenant.tenantId, { outcome: "needs" })).items).toEqual([]);
    expect((await queryLast7(o.owner, o.tenant.tenantId)).needsYou).toBe(0);
  });
});

describe("Q52: approved prices are found by the name the caller says", () => {
  const ask = (org: Org, name: string, extra: Record<string, unknown> = {}) => post(pricing, org, conv(), { service_key: name, ...extra });

  it("'Gutter cleaning', 'gutter cleaning' and a dashed spelling all find the approved range", async () => {
    const o = await makeOrg("r1-price");
    await rule(o, {});
    for (const said of ["Gutter cleaning", "gutter cleaning ", "gutter-cleaning", "GUTTER  CLEANING."]) {
      const r = await ask(o, said);
      expect(r.status, said).toBe("ok");
      expect(r.say).toContain("150 to 300 dollars");
    }
  });

  it("an unknown service lists the approved, valid names only, with no figures; every listed name works when asked again", async () => {
    const o = await makeOrg("r1-price2");
    await rule(o, {});
    await rule(o, { service_key: "roof-repair", label: "Roof repair", min_cents: 99900, max_cents: 123400 });
    await rule(o, { service_key: "roof-inspection", label: "Roof inspection with written report", min_cents: 20000, max_cents: 20000 });
    await rule(o, { service_key: "draft-only", label: "Draft only service" }, false);
    await rule(o, { service_key: "old-job", label: "Expired service", valid_from: "2019-01-01", valid_to: "2019-12-31" });
    const r = await ask(o, "gutters"); // not a match: no loose matching
    expect(r).toMatchObject({ status: "unavailable", say: FIXED_LINES.price_estimator.en, data: { reason: "no_rule" } });
    const names = r.data!.services as string[];
    expect([...names].sort()).toEqual(["Gutter cleaning", "Roof inspection with written report", "Roof repair"]);
    expect(JSON.stringify(r)).not.toMatch(/150|300|999|1234|\$/);
    for (const name of names) expect((await ask(o, name)).status, name).toBe("ok");
  });

  it("two services whose names are equal in the first 40 characters each get their own price", async () => {
    const o = await makeOrg("r1-price-long");
    const front = "Standard residential exterior window cleaning, front of the house";
    const back = "Standard residential exterior window cleaning, back of the house";
    await rule(o, { service_key: "window-front", label: front, min_cents: 10000, max_cents: 12000 });
    await rule(o, { service_key: "window-back", label: back, min_cents: 20000, max_cents: 22000 });
    expect((await ask(o, front)).say).toContain("100 to 120 dollars");
    expect((await ask(o, back)).say).toContain("200 to 220 dollars");
  });

  it("a name in another script, a 100 character name and a renamed price are found", async () => {
    const o = await makeOrg("r1-price-names");
    const long = `Full exterior repaint of a two storey home ${"with trim and shutters ".repeat(4)}`.slice(0, 100).trim();
    await rule(o, { service_key: "service", label: "屋根修理", min_cents: 30000, max_cents: 40000 });
    await rule(o, { service_key: "long-job", label: long, min_cents: 500000, max_cents: 600000 });
    expect((await ask(o, "屋根修理")).say).toContain("300 to 400 dollars");
    expect((await ask(o, long)).say).toContain("5000 to 6000 dollars");
    // A rename: the price is saved again under the new label (a new draft from the approved one) and approved.
    const approved = await rule(o, { service_key: "gutter-cleaning", label: "Gutter cleaning" });
    const renamed = await rule(o, { id: approved, service_key: "gutter-cleaning", label: "Gutter and downspout cleaning" });
    expect(renamed).not.toBe(approved);
    expect((await ask(o, "Gutter and downspout cleaning")).status).toBe("ok");
    const old = await ask(o, "Gutter cleaning");
    expect(old.status).toBe("unavailable");
    expect(old.data!.services as string[]).toContain("Gutter and downspout cleaning");
  });

  it("two labels on one old key each get their own price; one label with two start dates takes the newest valid", async () => {
    const o = await makeOrg("r1-price-key");
    await rule(o, { service_key: "roof", label: "Roof one story", min_cents: 10000, max_cents: 12000, valid_from: "2021-01-01" });
    await rule(o, { service_key: "roof", label: "Roof two story", min_cents: 20000, max_cents: 22000, valid_from: "2024-01-01" });
    expect((await ask(o, "Roof one story")).say).toContain("100 to 120 dollars");
    expect((await ask(o, "Roof two story")).say).toContain("200 to 220 dollars");
    await rule(o, { service_key: "gutter", label: "Gutter guard", min_cents: 30000, max_cents: 32000, valid_from: "2020-01-01" });
    await rule(o, { service_key: "gutter", label: "Gutter guard", min_cents: 40000, max_cents: 42000, valid_from: "2023-01-01" });
    await rule(o, { service_key: "gutter", label: "Gutter guard", min_cents: 50000, max_cents: 52000, valid_from: "2090-01-01" });
    expect((await ask(o, "gutter guard")).say).toContain("400 to 420 dollars");
  });

  it("labels that differ only in symbols on one shared key: each exact name gets its own price, the loose name gets the list", async () => {
    const o = await makeOrg("r1-price-sym");
    await rule(o, { service_key: "tree-removal-30-ft", label: "Tree removal < 30 ft", min_cents: 10000, max_cents: 10000 });
    await rule(o, { service_key: "tree-removal-30-ft", label: "Tree removal > 30 ft", min_cents: 90000, max_cents: 90000, valid_from: "2024-01-01" });
    expect((await ask(o, "Tree removal < 30 ft")).say).toContain("100 dollars");
    expect((await ask(o, " tree removal > 30 FT ")).say).toContain("900 dollars");
    const r = await ask(o, "Tree removal 30 ft");
    expect(r).toMatchObject({ status: "unavailable", say: FIXED_LINES.price_estimator.en });
    expect([...(r.data!.services as string[])].sort()).toEqual(["Tree removal < 30 ft", "Tree removal > 30 ft"]);
    expect(JSON.stringify(r)).not.toMatch(/100|900/);
  });

  it("P58-c: services named A+B and A#B, saved as new rules, keep their own keys and each is quoted its own price", async () => {
    const o = await makeOrg("p58-price-sym");
    for (const [label, cents] of [["A+B", 10000], ["A#B", 90000]] as const) {
      const used = (await db.from("pricing_rules").select("service_key, label").eq("tenant_id", o.tenant.tenantId)).data ?? [];
      await rule(o, { service_key: uniqueServiceKey(label, used), label, min_cents: cents, max_cents: cents });
    }
    const { data } = await db.from("pricing_rules").select("service_key, label").eq("tenant_id", o.tenant.tenantId).eq("status", "approved");
    expect(new Set((data ?? []).map((r) => r.service_key)).size).toBe(2);
    expect((await ask(o, "A+B")).say).toContain("100 dollars");
    expect((await ask(o, "A#B")).say).toContain("900 dollars");
  });

  it("a name that fits two different services gets no figure and the list", async () => {
    const o = await makeOrg("r1-price-two");
    await rule(o, { service_key: "roof-a", label: "Roof repair", min_cents: 10000, max_cents: 20000 });
    await rule(o, { service_key: "roof-b", label: "Roof-repair!", min_cents: 30000, max_cents: 40000 });
    const r = await ask(o, "roof repair.") /* not an exact label: an exact label now wins */;
    expect(r).toMatchObject({ status: "unavailable", say: FIXED_LINES.price_estimator.en });
    expect([...(r.data!.services as string[])].sort()).toEqual(["Roof repair", "Roof-repair!"]);
    expect(JSON.stringify(r)).not.toMatch(/100|200|300|400/);
  });

  it("the list is capped", async () => {
    const o = await makeOrg("r1-price3");
    for (let i = 0; i < 24; i += 1) await rule(o, { service_key: `svc-${String(i).padStart(2, "0")}`, label: `Service ${String(i).padStart(2, "0")}` });
    const r = await ask(o, "nothing");
    expect((r.data!.services as string[]).length).toBe(20);
  });
});

describe("Q53: a failed tool call can be tried again", () => {
  it("an error, then the same request again, records the callback once; later repeats replay the success", async () => {
    const o = await makeOrg("r1-retry");
    const c = conv();
    const params = { reason: "Water in the basement", best_time: "morning" };
    faults.failOnce.add(SERVICE_RPC.callbackRequest);
    const first = await post(callback, o, c, params);
    expect(first.status).toBe("error");
    const finished = await until(
      async () => (await db.from("tool_calls").select("status").eq("tenant_id", o.tenant.tenantId).eq("provider_conversation_id", c)).data ?? [],
      (r) => r.length === 1 && r[0]!.status === "error",
    );
    expect(finished).toEqual([{ status: "error" }]);

    const second = await post(callback, o, c, params);
    expect(second.status).toBe("ok");
    const intents = async () => (await db.from("conversation_intents").select("id").eq("tenant_id", o.tenant.tenantId).eq("provider_conversation_id", c).eq("kind", "callback")).data ?? [];
    expect(await intents()).toHaveLength(1);
    await until(async () => (await db.from("tool_calls").select("status").eq("tenant_id", o.tenant.tenantId).eq("provider_conversation_id", c).single()).data?.status, (s) => s === "ok");
    const third = await post(callback, o, c, params);
    expect(third).toMatchObject({ status: "ok" });
    expect(await intents()).toHaveLength(1);
    expect((await db.from("tool_calls").select("id").eq("tenant_id", o.tenant.tenantId).eq("provider_conversation_id", c)).data).toHaveLength(1);
  });

  it("two simultaneous retries after an error run the work once", async () => {
    const o = await makeOrg("r1-retry2");
    const c = conv();
    const params = { reason: "No heat since last night" };
    faults.failOnce.add(SERVICE_RPC.callbackRequest);
    expect((await post(callback, o, c, params)).status).toBe("error");
    await until(async () => (await db.from("tool_calls").select("status").eq("tenant_id", o.tenant.tenantId).eq("provider_conversation_id", c).single()).data?.status, (s) => s === "error");
    const both = await Promise.all([post(callback, o, c, params), post(callback, o, c, params)]);
    expect(both.map((b) => b.status).sort()).toEqual(["ok", "pending"]);
    const intents = (await db.from("conversation_intents").select("id").eq("tenant_id", o.tenant.tenantId).eq("provider_conversation_id", c).eq("kind", "callback")).data;
    expect(intents).toHaveLength(1);
  });
});

describe("Q57: a job taken on a call raises 'A new job' once, when the call is linked", () => {
  it("nothing before the call is linked, one alert after, none again on a repeat", async () => {
    const o = await makeOrg("r1-job");
    const c = conv();
    expect((await post(lead, o, c, { caller_name: "Pat Example", scope: "Clogged gutter" })).status).toBe("ok");
    const jobs = async () => (await db.from("leads").select("id, source_call_id").eq("tenant_id", o.tenant.tenantId).eq("source_conversation_id", c)).data ?? [];
    const [job] = await jobs();
    expect(job).toBeDefined();
    expect(await eventsOf(o, "new_job")).toEqual([]);
    const callId = await ingest(o, c);
    expect((await jobs())[0]!.source_call_id).toBe(callId);
    const events = await eventsOf(o, "new_job");
    expect(events).toHaveLength(1);
    expect(events[0]!.subject_id ?? (await db.from("notification_events").select("subject_id").eq("id", events[0]!.id).single()).data?.subject_id).toBe(job!.id);
    await db.rpc(SERVICE_RPC.linkConversationArtifacts, { p_tenant_id: o.tenant.tenantId, p_call_id: callId });
    expect(await eventsOf(o, "new_job")).toHaveLength(1);
  });
});
