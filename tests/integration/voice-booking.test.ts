/**
 * Q45 voice booking through the real route handlers (auth, idempotency, the stored offer) on the local database, with the
 * scheduling world's fake Google. Synthetic tenants and 555-01xx numbers only. Only the provider resolver is injected
 * (the routes' own dependency factory is replaced); every other fetch to a non-local host fails the test. L-008: only
 * this file's own rows are asserted on.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Temporal } from "temporal-polyfill";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingCanonical } from "@/modules/receptionist/compile";
import { DAY_NAMES, FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { offerText } from "@/modules/receptionist/say";
import { BOOKING_REVIEW } from "@/modules/receptionist/skills";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { consentQuestion } from "@/modules/texts/consent-script";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { createMemberSession, createTenant, deleteTenant, type SyntheticTenant } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";
import { db, defineWorld, type Env } from "../support/scheduling-world";

const hooks = vi.hoisted(() => ({ resolver: null as unknown }));
vi.mock("@/modules/scheduling/voice-deps", () => ({
  voiceDepsFor: async (service: unknown) => ({ service, read: hooks.resolver, write: hooks.resolver }),
}));

const { POST: check } = await import("@/app/api/tools/check_availability/route");
const { POST: book } = await import("@/app/api/tools/book_visit/route");
const { POST: callbackTool } = await import("@/app/api/tools/callback/route");
const { POST: leadTool } = await import("@/app/api/tools/lead/route");
const { POST: emergencyTool } = await import("@/app/api/tools/emergency/route");
const { POST: consentTool } = await import("@/app/api/tools/text_consent/route");

const w = defineWorld("voice-booking");
const CALLER = "+15550100061";
const NAME = "Pat Example";
const ADDRESS = "12 Example Street";
const secrets = new Map<string, string>();
let other: SyntheticTenant;

const realFetch = globalThis.fetch;
const logged: string[] = [];
const bookingReview = { ...BOOKING_REVIEW };

async function credential(tenant: SyntheticTenant, actor: string): Promise<string> {
  const secret = randomBytes(24).toString("base64url");
  const { error } = await db.rpc(SERVICE_RPC.toolCredentialRotate, {
    p_tenant_id: tenant.tenantId,
    p_agent_id: tenant.agentId,
    p_secret_hash: createHash("sha256").update(secret).digest("hex"),
    p_actor: actor,
  });
  if (error) throw error;
  secrets.set(tenant.tenantId, secret);
  return secret;
}

beforeAll(async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error(`blocked outbound fetch ${new URL(url).host}`);
    return realFetch(input, init);
  }) as typeof fetch;
  await credential(w.tenant, w.owner.userId);
  other = await createTenant(db, "voice-booking-b");
  await credential(other, w.owner.userId);
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  await deleteTenant(db, other.tenantId);
});
beforeEach(() => {
  Object.assign(BOOKING_REVIEW, { approvedBy: "Test Person", approvedAt: "2026-12-15T00:00:00Z", sha256: sha256Hex(bookingCanonical()) });
  for (const m of ["error", "warn", "log", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
});
afterEach(() => {
  Object.assign(BOOKING_REVIEW, bookingReview);
  vi.restoreAllMocks();
});

interface Answer {
  http: number;
  body: { status: string; say: string; data: Record<string, unknown> | null } | null;
}
async function post(handler: (r: Request) => Promise<Response>, conv: string, params: Record<string, unknown>, o: { tenant?: SyntheticTenant; bearer?: string; from?: string | null } = {}): Promise<Answer> {
  const tenant = o.tenant ?? w.tenant;
  const headers: Record<string, string> = { "content-type": "application/json" };
  const bearer = o.bearer ?? `${tenant.agentId}.${secrets.get(tenant.tenantId)}`;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const callInfo = { conversation_id: conv, from_phone_number: o.from === undefined ? CALLER : o.from };
  const res = await handler(new Request("http://localhost/api/tools/x", { method: "POST", headers, body: JSON.stringify({ ...params, lang: "en", call_info: callInfo }) }));
  const text = await res.text();
  return { http: res.status, body: text ? JSON.parse(text) : null };
}

// The wrapper stores its answer after the response goes; the next tool call of a real call comes seconds later.
async function settled(conv: string, tenantId = w.tenantId) {
  for (let i = 0; i < 100; i += 1) {
    const { data } = await db.from("tool_calls").select("status").eq("tenant_id", tenantId).eq("provider_conversation_id", conv);
    if ((data ?? []).length > 0 && (data ?? []).every((r) => r.status !== null)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("tool_calls row never finished");
}
const toolRows = async (conv: string, tenantId = w.tenantId) => (await db.from("tool_calls").select("tool").eq("tenant_id", tenantId).eq("provider_conversation_id", conv)).data ?? [];
const visitsOf = async (conv: string) =>
  (await db.from("appointments").select("id, status, created_by_kind, source_conversation_id, source_call_id, lead_id, staff_id").eq("tenant_id", w.tenantId).eq("source_conversation_id", conv)).data ?? [];
const conv = () => `conv_${randomUUID()}`; // the post-call envelope wants the provider's id shape
const dayOf = (startIso: string) => Temporal.Instant.from(startIso).toZonedDateTimeISO("America/New_York").toPlainDate().toString();

/** A fresh day, and exactly one active person (with or without a calendar), so who is picked is not in question. */
async function scene(withCalendar: boolean, budgetMs = 300) {
  await db.from("staff").update({ active: false }).eq("tenant_id", w.tenantId);
  w.nextDay();
  const env = w.makeEnv({ budgetMs });
  hooks.resolver = env.fr.resolver;
  const staff = await env.newStaff(withCalendar);
  return { env, staff, day: dayOf(w.slot()) };
}
const offered = async (c: string, day: string, params: Record<string, unknown> = {}) => {
  const r = await check(new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${w.tenant.agentId}.${secrets.get(w.tenantId)}` }, body: JSON.stringify({ date_from: day, ...params, lang: "en", call_info: { conversation_id: c, from_phone_number: CALLER } }) }));
  const body = (await r.json()) as Answer["body"];
  await settled(c);
  return { body: body!, starts: ((body!.data?.slots ?? []) as { start: string }[]).map((s) => s.start) };
};
const bookParams = (start: string, over: Record<string, unknown> = {}) => ({ start, caller_name: NAME, site_address: ADDRESS, caller_confirmed: true, ...over });
const eventsOf = (env: Env, id: string) => env.fake.eventsWithPrefix(id.replaceAll("-", ""));

const T = 60_000;

describe("auth (1) and the gate (2)", () => {
  it("1: no bearer, a wrong secret, an old (revoked) key and another tenant's agent id are 401 and write nothing", async () => {
    const c = conv();
    expect((await post(check, c, {}, { bearer: "" })).http).toBe(401);
    expect((await post(check, c, {}, { bearer: `${w.tenant.agentId}.wrong` })).http).toBe(401);
    expect((await post(book, c, bookParams("2030-01-01T15:00:00Z"), { bearer: `${other.agentId}.${secrets.get(w.tenantId)}` })).http).toBe(401);
    const old = secrets.get(w.tenantId)!;
    await credential(w.tenant, w.owner.userId); // the old one is revoked
    expect((await post(check, c, {}, { bearer: `${w.tenant.agentId}.${old}` })).http).toBe(401);
    expect(await toolRows(c)).toEqual([]);
  }, T);

  it("2: not approved: both routes say unavailable with the fallback line, and nothing is read or written", async () => {
    const { staff } = await scene(false);
    Object.assign(BOOKING_REVIEW, bookingReview);
    const c = conv();
    for (const [route, params] of [[check, {}], [book, bookParams("2030-01-01T15:00:00Z")]] as const) {
      const r = await post(route, c, params);
      expect(r.body).toMatchObject({ status: "unavailable", say: FIXED_LINES.fallback.en });
    }
    expect(await visitsOf(c)).toEqual([]);
    expect((await db.from("leads").select("id").eq("tenant_id", w.tenantId)).data ?? []).toEqual([]);
    expect(await toolRows(c)).toEqual([]); // the gate sits before the idempotency record, not inside the run
    expect(staff).toBeTruthy();
  }, T);
});

describe("the offer (3, 4, 5)", () => {
  it("3: up to 3 distinct future starts, none over a visit or an outside busy time; the words are the fixed line", async () => {
    const { env, staff, day } = await scene(true);
    const { body: opening, starts: first } = await offered(conv(), day);
    expect(first.length).toBe(3);
    // Several starts on one day are said as one phrase: the day once, not a list of full dates.
    expect(new Set(first.slice(0, 2).map(dayOf))).toEqual(new Set([day]));
    expect(opening.say.split(DAY_NAMES.en[Temporal.PlainDate.from(day).dayOfWeek % 7]!)).toHaveLength(2);
    expect(opening.say).toBe(`I have ${offerText(first, "America/New_York", opening.data!.today as string, "en")}. Which works best for you?`);
    // A visit on the first start and a busy block on the second: neither is offered again.
    await hold(env, staff, first[0]!);
    env.fake.busy.set(env.calOf(staff), [{ start: first[1]!, end: new Date(Date.parse(first[1]!) + 3600_000).toISOString() }]);
    const { body, starts } = await offered(conv(), day);
    expect(new Set(starts).size).toBe(starts.length);
    expect(starts.length).toBeLessThanOrEqual(3);
    for (const s of starts) {
      expect(Date.parse(s)).toBeGreaterThan(Date.now());
      expect(s).not.toBe(first[0]);
      expect(s).not.toBe(first[1]);
    }
    expect(body.status).toBe("ok");
    expect(body.say.startsWith("I have ")).toBe(true);
  }, T);

  it("3b: the same check again on the same call, after a slot was taken and a minute has passed: the taken time is not offered again (never replayed)", async () => {
    const { env, staff, day } = await scene(true);
    const c = conv();
    const first = (await offered(c, day)).starts;
    expect(first.length).toBeGreaterThan(1);
    await hold(env, staff, first[0]!);
    // Within a minute the same check is a doubled call and gets its stored answer; after that it is asked afresh.
    expect((await offered(c, day)).starts).toEqual(first);
    ownerSql(`update public.tool_calls set completed_at = now() - interval '2 minutes' where tenant_id = '${w.tenantId}' and provider_conversation_id = '${c}' and tool = 'check_availability'`);
    const again = (await offered(c, day)).starts;
    expect(again).not.toContain(first[0]);
    expect(again.length).toBeGreaterThan(0);
    expect(await toolRows(c)).toHaveLength(1); // one row, opened again, not a second one
  }, T);

  it("3c: time_from offers only starts at or after it, one of them books, and the answer says today's date", async () => {
    const { day } = await scene(false);
    const c = conv();
    const { body, starts } = await offered(c, day, { time_from: "14:00" });
    expect(starts.length).toBeGreaterThan(0);
    for (const s of starts) expect(Temporal.Instant.from(s).toZonedDateTimeISO("America/New_York").hour).toBeGreaterThanOrEqual(14);
    const today = Temporal.Now.zonedDateTimeISO("America/New_York").toPlainDate();
    expect(body.data?.today).toBe(`${today}, ${DAY_NAMES.en[today.dayOfWeek % 7]}`);
    expect((await post(book, c, bookParams(starts[0]!))).body?.status).toBe("ok");
  }, T);

  it("3d: a day past the booking horizon: no_slots, and the answer still says today's date", async () => {
    await scene(false);
    const today = Temporal.Now.zonedDateTimeISO("America/New_York").toPlainDate();
    const { body } = await offered(conv(), today.add({ days: 400 }).toString());
    expect(body.status).toBe("unavailable");
    expect(body.data).toMatchObject({ reason: "no_slots", today: `${today}, ${DAY_NAMES.en[today.dayOfWeek % 7]}` });
  }, T);

  it("4: two active visit types and none named (or a wrong name): needs_info with both names", async () => {
    const { day } = await scene(false);
    const t = await w.owner.client.rpc("appointment_type_save", { p_tenant_id: w.tenantId, p_type_id: null, p_name: "Repair", p_duration_minutes: 30, p_buffer_before_minutes: 0, p_buffer_after_minutes: 0, p_min_lead_minutes: 0, p_horizon_days: 150 });
    expect(t.error).toBeNull();
    try {
      for (const params of [{}, { visit_type: "Nonsense" }]) {
        const { body } = await offered(conv(), day, params);
        expect(body.status).toBe("needs_info");
        expect(body.data).toMatchObject({ reason: "which_visit", visit_types: expect.arrayContaining(["Estimate", "Repair"]), today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}, \w+day$/) });
      }
      expect((await offered(conv(), day, { visit_type: "repair" })).body.status).toBe("ok");
    } finally {
      await db.from("appointment_types").update({ active: false }).eq("id", (t.data as { id: string }).id);
    }
  }, T);

  it("5: a calendar that is slow (past the budget) or fails: unavailable, calendar_unavailable, no times offered", async () => {
    const { env, day } = await scene(true);
    env.fake.slowNext("freeBusy", 900);
    const slow = await offered(conv(), day);
    expect(slow.body).toMatchObject({ status: "unavailable", data: { reason: "calendar_unavailable" } });
    expect(slow.starts).toEqual([]);
    env.fake.failNext("freeBusy", "unavailable");
    expect((await offered(conv(), day)).body).toMatchObject({ status: "unavailable" });
  }, T);
});

describe("booking (6 to 10)", () => {
  async function bookFirst(withCalendar: boolean) {
    const s = await scene(withCalendar);
    const c = conv();
    const { starts } = await offered(c, s.day);
    return { ...s, c, starts };
  }

  it("6: no calendar: ok, the booked line, a confirmed visit made by the receptionist, the lead has the name", async () => {
    const { c, starts } = await bookFirst(false);
    const r = await post(book, c, bookParams(starts[0]!));
    expect(r.body?.status).toBe("ok");
    expect(r.body?.say.startsWith("You're booked for ")).toBe(true);
    const [v] = await visitsOf(c);
    expect(v).toMatchObject({ status: "confirmed", created_by_kind: "receptionist", source_conversation_id: c });
    // The lead is a job; the caller's name lives on its contact.
    const job = await db.from("leads").select("contact_id").eq("id", v!.lead_id).single();
    const contact = await db.from("contacts").select("name").eq("id", job.data?.contact_id).single();
    expect(contact.data?.name).toBe(NAME);
  }, T);

  it("7: with a calendar: ok, confirmed and synced, one event with the visit's event id", async () => {
    const { env, c, starts } = await bookFirst(true);
    const r = await post(book, c, bookParams(starts[0]!));
    expect(r.body?.status).toBe("ok");
    const [v] = await visitsOf(c);
    expect(v!.status).toBe("confirmed");
    const mine = eventsOf(env, v!.id);
    expect(mine).toHaveLength(1);
  }, T);

  it("8: Google answers after the budget: pending (never 'booked'); after it lands and the job runs: confirmed, one event", async () => {
    const { env, c, starts } = await bookFirst(true);
    env.fake.failNext("create", "late_timeout");
    const r = await post(book, c, bookParams(starts[0]!));
    expect(r.body?.status).toBe("pending");
    expect(r.body?.say).toBe(FIXED_LINES.booking_pending.en);
    expect(r.body?.say.toLowerCase()).not.toContain("booked");
    const [v] = await visitsOf(c);
    expect(v!.status).toBe("pending_external");
    env.fake.landAll();
    await w.minutes(env, 12);
    expect((await w.row(v!.id)).status).toBe("confirmed");
    expect(eventsOf(env, v!.id)).toHaveLength(1);
  }, T);

  it("9: Google down on the write: pending; after it recovers the job confirms the visit", async () => {
    const { env, c, starts } = await bookFirst(true);
    env.fake.failAlways("create", "unavailable");
    const r = await post(book, c, bookParams(starts[0]!));
    expect(r.body?.status).toBe("pending");
    const [v] = await visitsOf(c);
    expect(v!.status).toBe("pending_external");
    env.fake.clearFaults();
    await w.minutes(env, 12);
    expect((await w.row(v!.id)).status).toBe("confirmed");
  }, T);

  it("10: Google refuses the write: never 'booked'; the visit is not confirmed", async () => {
    const { env, c, starts } = await bookFirst(true);
    env.fake.failAlways("create", "failed");
    const r = await post(book, c, bookParams(starts[0]!));
    expect(r.body?.say.toLowerCase()).not.toContain("booked");
    expect(["error", "pending"]).toContain(r.body?.status);
    const [v] = await visitsOf(c);
    expect(v!.status).not.toBe("confirmed");
    env.fake.clearFaults();
  }, T);
});

describe("what may be booked (11 to 17)", () => {
  it("11: a start never offered, offered on another call, or offered 31 minutes ago: needs_info and no visit", async () => {
    const { day } = await scene(false);
    const a = conv();
    const { starts } = await offered(a, day);
    const never = new Date(Date.parse(starts[0]!) + 7 * 60_000).toISOString();
    expect((await post(book, a, bookParams(never))).body).toMatchObject({ status: "needs_info", data: { reason: "not_offered" } });
    const b = conv();
    expect((await post(book, b, bookParams(starts[0]!))).body).toMatchObject({ status: "needs_info", data: { reason: "not_offered" } });
    await db.from("tool_calls").update({ completed_at: new Date(Date.now() - 31 * 60_000).toISOString() }).eq("tenant_id", w.tenantId).eq("provider_conversation_id", a);
    expect((await post(book, a, bookParams(starts[0]!))).body).toMatchObject({ status: "needs_info", data: { reason: "not_offered" } });
    expect(await visitsOf(a)).toEqual([]);
    expect(await visitsOf(b)).toEqual([]);
  }, T);

  it("12: caller_confirmed false or missing: confirm_first, no visit, no lead", async () => {
    const { day } = await scene(false);
    const c = conv();
    const { starts } = await offered(c, day);
    const leadsBefore = (await db.from("leads").select("id").eq("tenant_id", w.tenantId)).data?.length;
    for (const over of [{ caller_confirmed: false }, { caller_confirmed: undefined }]) {
      expect((await post(book, c, bookParams(starts[0]!, over))).body).toMatchObject({ status: "needs_info", data: { reason: "confirm_first" } });
    }
    expect(await visitsOf(c)).toEqual([]);
    expect((await db.from("leads").select("id").eq("tenant_id", w.tenantId)).data?.length).toBe(leadsBefore);
  }, T);

  it("13: the time is taken after the offer (a visit, then an outside busy block): slot_taken with the slot_gone line, no second visit", async () => {
    const { env, staff, day } = await scene(true);
    const c = conv();
    const { starts } = await offered(c, day);
    await hold(env, staff, starts[0]!);
    const r = await post(book, c, bookParams(starts[0]!));
    expect(r.body).toMatchObject({ status: "unavailable", say: FIXED_LINES.slot_gone.en, data: { reason: "slot_taken" } });
    env.fake.busy.set(env.calOf(staff), [{ start: starts[1]!, end: new Date(Date.parse(starts[1]!) + 3600_000).toISOString() }]);
    expect((await post(book, c, bookParams(starts[1]!))).body).toMatchObject({ status: "unavailable", data: { reason: "slot_taken" } });
    expect(await visitsOf(c)).toEqual([]);
  }, T);

  it("13b: a refusal is not replayed: the same body after the outside block is gone books the visit, and a confirmed one is replayed", async () => {
    const { env, staff, day } = await scene(true);
    const c = conv();
    const { starts } = await offered(c, day);
    const busy = [{ start: starts[1]!, end: new Date(Date.parse(starts[1]!) + 3600_000).toISOString() }];
    env.fake.busy.set(env.calOf(staff), busy);
    expect((await post(book, c, bookParams(starts[1]!))).body).toMatchObject({ status: "unavailable", data: { reason: "slot_taken" } });
    env.fake.busy.set(env.calOf(staff), []);
    expect((await post(book, c, bookParams(starts[1]!))).body?.status).toBe("ok");
    await settled(c);
    expect(await visitsOf(c)).toHaveLength(1);
    expect((await post(book, c, bookParams(starts[1]!))).body?.status).toBe("ok");
    expect(await visitsOf(c)).toHaveLength(1);
  }, T);

  it("14: the same body twice at once: one visit and one event; again later: the stored answer; another spelling of the name: the same visit", async () => {
    const { env, c, starts } = await (async () => {
      const s = await scene(true);
      const c = conv();
      return { ...s, c, starts: (await offered(c, s.day)).starts };
    })();
    const params = bookParams(starts[0]!);
    const both = await Promise.all([post(book, c, params), post(book, c, params)]);
    for (const r of both) expect(["ok", "pending"]).toContain(r.body?.status);
    await settled(c);
    const visits = await visitsOf(c);
    expect(visits).toHaveLength(1);
    expect(eventsOf(env, visits[0]!.id)).toHaveLength(1);
    const again = await post(book, c, params);
    expect(again.body?.status).toBe("ok");
    const respelled = await post(book, c, bookParams(starts[0]!, { caller_name: "Patricia Example" }));
    expect(respelled.body?.status).toBe("ok");
    expect((await visitsOf(c)).map((v) => v.id)).toEqual([visits[0]!.id]);
  }, T);

  it("15: a second, different start on the same call: already_booked, still one live visit", async () => {
    const { day } = await scene(false);
    const c = conv();
    const { starts } = await offered(c, day);
    expect((await post(book, c, bookParams(starts[0]!))).body?.status).toBe("ok");
    // The last offer does not overlap the first (a visit blocks its own hour), so only the one-visit-per-call rule can refuse it.
    expect((await post(book, c, bookParams(starts[starts.length - 1]!))).body).toMatchObject({ status: "unavailable", data: { reason: "already_booked" } });
    expect(await visitsOf(c)).toHaveLength(1);
  }, T);

  it("15b: a second start while the first visit is only pending: already_booked, with words that are true for any state", async () => {
    const { env, day } = await scene(true);
    const c = conv();
    const { starts } = await offered(c, day);
    env.fake.failAlways("create", "unavailable");
    const first = await post(book, c, bookParams(starts[0]!));
    expect(first.body?.status).toBe("pending");
    const second = await post(book, c, bookParams(starts[starts.length - 1]!));
    expect(second.body).toMatchObject({ status: "unavailable", say: FIXED_LINES.already_booked.en, data: { reason: "already_booked" } });
    expect(second.body?.say.toLowerCase()).not.toContain("booked");
    expect((await visitsOf(c)).map((v) => v.status)).toEqual(["pending_external"]);
  }, T);

  it("16: another tenant's key with this call's id and an offered start: not_offered, nothing of A's changes", async () => {
    const { day } = await scene(false);
    const c = conv();
    const { starts } = await offered(c, day);
    const r = await post(book, c, bookParams(starts[0]!), { tenant: other });
    expect(r.body).toMatchObject({ status: "needs_info", data: { reason: "not_offered" } });
    expect(await visitsOf(c)).toEqual([]);
    expect((await db.from("appointments").select("id").eq("tenant_id", other.tenantId)).data ?? []).toEqual([]);
  }, T);

  it("17: no caller id and no number given: need_number, no visit", async () => {
    const { day } = await scene(false);
    const c = conv();
    const { starts } = await offered(c, day);
    const r = await post(book, c, bookParams(starts[0]!), { from: null });
    expect(r.body).toMatchObject({ status: "needs_info", data: { reason: "need_number" } });
    expect(await visitsOf(c)).toEqual([]);
  }, T);
});

describe("review fixes (caller id, lead before the recheck)", () => {
  const OTHER_CUSTOMER = "+15550100062";

  it("20: a spoken callback number that is another customer's: the job and visit stay on the caller id's contact", async () => {
    const { day } = await scene(false);
    const c = conv();
    const { starts } = await offered(c, day);
    const y = await db.from("contacts").insert({ tenant_id: w.tenantId, name: "Other Customer", phone_e164: OTHER_CUSTOMER }).select("id").single();
    expect(y.error).toBeNull();
    const r = await post(book, c, bookParams(starts[0]!, { callback_number: OTHER_CUSTOMER }));
    expect(r.body?.status).toBe("ok");
    const [v] = await visitsOf(c);
    const job = await db.from("leads").select("contact_id").eq("id", v!.lead_id).single();
    const mine = await db.from("contacts").select("phone_e164").eq("id", job.data?.contact_id).single();
    expect(mine.data?.phone_e164).toBe(CALLER);
    expect(job.data?.contact_id).not.toBe(y.data?.id);
    expect((await db.from("leads").select("id").eq("tenant_id", w.tenantId).eq("contact_id", y.data!.id)).data ?? []).toEqual([]);
    expect((await db.from("appointments").select("id").eq("tenant_id", w.tenantId).eq("contact_id", y.data!.id)).data ?? []).toEqual([]);
    expect((await db.from("contacts").select("name").eq("id", y.data!.id).single()).data?.name).toBe("Other Customer");
  }, T);

  it("21: caller id withheld, the spoken number given: the visit is filed under the spoken number", async () => {
    const { day } = await scene(false);
    const c = conv();
    const { starts } = await offered(c, day);
    const r = await post(book, c, bookParams(starts[0]!, { callback_number: "+15550100063" }), { from: null });
    expect(r.body?.status).toBe("ok");
    const [v] = await visitsOf(c);
    const job = await db.from("leads").select("contact_id").eq("id", v!.lead_id).single();
    expect((await db.from("contacts").select("phone_e164").eq("id", job.data?.contact_id).single()).data?.phone_e164).toBe("+15550100063");
  }, T);

  it("22: a free/busy slower than the budget that then refuses: the caller hears pending, and a job exists for the call", async () => {
    const { env, staff, day } = await scene(true, 9000);
    const c = conv();
    const { starts } = await offered(c, day);
    // The recheck finds the time busy, but only after the request budget has already answered pending.
    env.fake.busy.set(env.calOf(staff), [{ start: starts[0]!, end: new Date(Date.parse(starts[0]!) + 3600_000).toISOString() }]);
    env.fake.slowNext("freeBusy", 5200);
    const r = await post(book, c, bookParams(starts[0]!));
    expect(r.body).toMatchObject({ status: "pending", say: FIXED_LINES.booking_pending.en });
    await settled(c);
    expect(await visitsOf(c)).toEqual([]);
    const lead = await db.from("leads").select("id").eq("tenant_id", w.tenantId).eq("source_conversation_id", c);
    expect(lead.data ?? []).toHaveLength(1);
  }, T);
});

describe("the text question (Q54)", () => {
  beforeAll(() => {
    ownerSql(`insert into public.text_senders (scope, tenant_id, messaging_service_sid, phone_e164, state, spanish_keywords_set) values ('tenant', '${w.tenantId}', 'MGq54synthetic01', '+15550100199', 'ready', true)`);
  });
  afterAll(() => {
    // Nothing waiting is left for the send job, and no other test gets the question.
    ownerSql(`delete from public.caller_texts where tenant_id = '${w.tenantId}'`);
    ownerSql(`delete from public.text_senders where tenant_id = '${w.tenantId}'`);
  });

  async function bookedAndAsked() {
    const { day } = await scene(false);
    const c = conv();
    const { starts } = await offered(c, day);
    const r = await post(book, c, bookParams(starts[0]!));
    const name = (await db.from("tenants").select("name").eq("id", w.tenantId).single()).data!.name as string;
    expect(r.body?.say.endsWith(` ${consentQuestion("en", name, CALLER.slice(-4))}`)).toBe(true);
    expect(r.body?.data).toEqual({ text_consent: "consent-v1" });
    await settled(c);
    const [v] = await visitsOf(c);
    return { c, visitId: v!.id as string };
  }
  const consentsOf = async (c: string) => (await db.from("text_consents").select("tenant_id, phone_e164, granted, language, script_version").eq("provider_conversation_id", c)).data;
  const textsOf = async (visitId: string) => (await db.from("caller_texts").select("kind, status, to_e164").eq("appointment_id", visitId)).data;

  it("a yes records one granted consent and queues one confirmation for the caller id; another tenant's key records nothing", async () => {
    const { c, visitId } = await bookedAndAsked();
    expect((await post(consentTool, c, { agreed: true }, { tenant: other })).body?.status).toBe("unavailable");
    expect(await consentsOf(c)).toEqual([]);
    expect((await post(consentTool, c, { agreed: true })).body).toMatchObject({ status: "ok", say: "Great, thanks." });
    expect(await consentsOf(c)).toEqual([{ tenant_id: w.tenantId, phone_e164: CALLER, granted: true, language: "en", script_version: "consent-v1" }]);
    expect(await textsOf(visitId)).toEqual([{ kind: "caller_confirmation", status: "waiting", to_e164: CALLER }]);
  }, T);

  it("a booking answer past the budget was never said: the yes is not recorded", async () => {
    const { c } = await bookedAndAsked();
    ownerSql(`update public.tool_calls set duration_ms = 5000 where tenant_id = '${w.tenantId}' and provider_conversation_id = '${c}' and tool = 'book_visit'`);
    expect((await post(consentTool, c, { agreed: true })).body?.status).toBe("unavailable");
    expect(await consentsOf(c)).toEqual([]);
  }, T);

  it("a no is recorded and queues nothing", async () => {
    const { c, visitId } = await bookedAndAsked();
    expect((await post(consentTool, c, { agreed: false })).body?.status).toBe("ok");
    expect((await consentsOf(c))!.map((r) => r.granted)).toEqual([false]);
    expect(await textsOf(visitId)).toEqual([]);
  }, T);
});

describe("after the call (19) and the logs (18)", () => {
  it("19: the post-call path links the visit to the call and the call reads booked", async () => {
    const { day } = await scene(false);
    const c = conv();
    const { starts } = await offered(c, day);
    expect((await post(book, c, bookParams(starts[0]!))).body?.status).toBe("ok");
    const raw = JSON.stringify(endedPayload({ conversationId: c, agentId: w.tenant.providerAgentId, projectId: w.tenant.providerProjectId, from: CALLER }));
    expect((await ingestPhonicWebhook(raw, signedHeaders(raw, process.env.PHONIC_WEBHOOK_SECRET!))).status).toBe(200);
    for (let i = 0; i < 10; i += 1) if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) break;
    const [v] = await visitsOf(c);
    const call = await db.from("calls").select("id, disposition").eq("tenant_id", w.tenantId).eq("provider_conversation_id", c).single();
    expect(call.data?.disposition).toBe("booked");
    expect(v!.source_call_id).toBe(call.data?.id);
  }, T);

  it("18: no phone number, name, address or bearer reached any log in this file", () => {
    const all = logged.join("\n");
    for (const secret of secrets.values()) expect(all).not.toContain(secret);
    for (const needle of [CALLER, CALLER.slice(2), NAME, "Patricia Example", ADDRESS]) expect(all).not.toContain(needle);
  });
});

describe("after the call: one owner email per alert (X6, protective emails on)", () => {
  const extraUsers: string[] = [];
  let owners: string[] = [];
  let otherOwner = "";

  beforeAll(async () => {
    const second = await createMemberSession(db, w.tenantId, "owner");
    otherOwner = (await createMemberSession(db, other.tenantId, "owner")).userId;
    owners = [w.owner.userId, second.userId];
    extraUsers.push(second.userId, otherOwner);
  });
  afterAll(async () => {
    for (const id of extraUsers) await db.auth.admin.deleteUser(id);
  });

  const emailIds = async (userId: string) =>
    (await db.from("notification_deliveries").select("notification_id").eq("user_id", userId).eq("channel", "email")).data!.map((d) => d.notification_id as string);
  /** The alert kinds this person has been emailed since `before`. */
  async function emailedSince(userId: string, before: string[]) {
    const fresh = (await emailIds(userId)).filter((id) => !before.includes(id));
    if (fresh.length === 0) return [];
    const notes = await db.from("notifications").select("event_id").in("id", fresh);
    const events = await db.from("notification_events").select("id, kind").in("id", notes.data!.map((n) => n.event_id));
    return notes.data!.map((n) => events.data!.find((e) => e.id === n.event_id)!.kind as string).sort();
  }
  const snapshot = async () => ({ first: await emailIds(owners[0]!), second: await emailIds(owners[1]!), other: await emailIds(otherOwner) });

  /** The real post-call path: webhook, inbox, then every link function in the worker's order. */
  async function endCall(c: string, tenant: SyntheticTenant = w.tenant, callerSays?: string) {
    const payload = endedPayload({ conversationId: c, agentId: tenant.providerAgentId, projectId: tenant.providerProjectId, from: CALLER });
    if (callerSays) {
      payload.data.conversation.items[1]!.live_transcript = callerSays;
      delete (payload.data.conversation.items[1] as { post_call_transcript?: string }).post_call_transcript;
    }
    const raw = JSON.stringify(payload);
    expect((await ingestPhonicWebhook(raw, signedHeaders(raw, process.env.PHONIC_WEBHOOK_SECRET!))).status).toBe(200);
    for (let i = 0; i < 10; i += 1) if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) break;
    const call = await db.from("calls").select("id").eq("tenant_id", tenant.tenantId).eq("provider_conversation_id", c).single();
    expect(call.error).toBeNull();
  }
  async function bookedOn(c: string) {
    const { day } = await scene(false);
    const { starts } = await offered(c, day);
    expect((await post(book, c, bookParams(starts[0]!))).body?.status).toBe("ok");
    await settled(c);
  }
  const askCallback = async (c: string) => expect((await post(callbackTool, c, { reason: "a question about the estimate" })).body?.status).toBe("ok");
  const takeJob = async (c: string, tenant: SyntheticTenant = w.tenant) =>
    expect((await post(leadTool, c, { caller_name: NAME, scope: "synthetic job" }, { tenant })).body?.status).toBe("ok");

  it.each([
    ["a booked call", [bookedOn], ["visit_booked"]],
    ["a callback only", [askCallback], ["call_needs_you"]],
    ["a job only", [takeJob], ["call_needs_you"]],
    ["a booking and a callback", [bookedOn, askCallback], ["call_needs_you", "visit_booked"]],
  ] as const)("%s: each owner is emailed exactly %s", async (_label, steps, kinds) => {
    const c = conv();
    const before = await snapshot();
    for (const step of steps) await step(c);
    await endCall(c);
    expect(await emailedSince(owners[0]!, before.first)).toEqual(kinds);
    expect(await emailedSince(owners[1]!, before.second)).toEqual(kinds);
    expect(await emailedSince(otherOwner, before.other)).toEqual([]);
  }, T);

  it.each([
    ["the receptionist flagged it and the caller also said a safety word", true],
    ["only the check after the call caught it", false],
  ])("a booking and an emergency (%s): one urgent email and the booking email", async (_label, toolFlagged) => {
    const c = conv();
    const before = await snapshot();
    await bookedOn(c);
    if (toolFlagged) expect((await post(emergencyTool, c, { kind: "other" })).body?.status).toBe("ok");
    await endCall(c, w.tenant, "i smell gas in my basement");
    expect(await emailedSince(owners[0]!, before.first)).toEqual(["urgent_call", "visit_booked"]);
    expect(await emailedSince(owners[1]!, before.second)).toEqual(["urgent_call", "visit_booked"]);
    expect(await emailedSince(otherOwner, before.other)).toEqual([]);
  }, T);

  it("another business's booked visit under the same conversation id does not hide this business's job", async () => {
    const c = conv();
    await bookedOn(c);
    const before = await snapshot();
    await takeJob(c, other);
    await endCall(c, other);
    expect(await emailedSince(otherOwner, before.other)).toEqual(["call_needs_you"]);
    expect(await emailedSince(owners[0]!, before.first)).toEqual([]);
  }, T);
});

// Local helper: a hold through the engine for a member (a visit taken by a person), as the calendar screen does.
async function hold(env: Env, staffId: string, startsAt: string) {
  const { holdVisit } = await import("@/modules/scheduling/book");
  const r = await holdVisit(env.deps(), { tenantId: w.tenantId, staffId, appointmentTypeId: w.typeId, startsAt });
  if (!r.ok) throw new Error(`hold ${r.code}`);
  return r;
}
