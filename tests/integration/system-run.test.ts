/**
 * Q39 system run: ONE synthetic business driven through every flow the product implements, on the LOCAL Supabase stack,
 * with every provider a fake. The point: a platform admin saves provider keys through `saveSecret` (the /admin/keys path),
 * and each webhook below verifies against THAT stored value (the environment's provider values are removed for the run).
 * Nothing here is live provider evidence; no network, no real keys, numbers are 555-01xx, addresses example.com.
 *
 * Not built, so not run (booking happens from the dashboard, not on a call): a voice booking tool. Step 5 therefore drives
 * the scheduling module the dashboard calls (`holdVisit`, `confirmVisit`).
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getExpectedTwilioSignature } from "twilio/lib/webhooks/webhooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { StripeCharge, StripeInvoice, StripePrice, StripeSubscription } from "@/integrations/stripe/billing";
import { createStrictStripeFake } from "@/integrations/stripe/fake";

const hoisted = vi.hoisted(() => ({ stripe: null as unknown, realAdapterReady: [] as boolean[] }));
// The Stripe seam: the REAL factory must report the dashboard-saved key as usable; the in-memory world then stands in for Stripe.
vi.mock("@/integrations/stripe/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/integrations/stripe/client")>();
  return {
    ...original,
    getStripeBilling: async () => {
      hoisted.realAdapterReady.push((await original.getStripeBilling()).ok);
      return { ok: true as const, stripe: hoisted.stripe };
    },
  };
});

import { createCheckoutSession } from "@/modules/billing/checkout";
import { ingestStripeWebhook } from "@/modules/billing/ingest";
import { loadBillingPage } from "@/modules/billing/queries";
import { createUsageStore } from "@/modules/billing/usage";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { deliverNotificationsBatch } from "@/modules/notifications/deliver";
import { saveSecret } from "@/modules/platform/secrets";
import { confirmVisit, holdVisit } from "@/modules/scheduling/book";
import { freeSlots } from "@/modules/scheduling/queries";
import { defaultSendDeps } from "@/modules/texts/send";
import { ingestTwilioWebhook } from "@/modules/texts/inbound";
import { getConfig, invalidateConfig, PLATFORM_SECRET_NAMES } from "@/server/config";
import { resetServerEnvForTests } from "@/server/env";
import { contractFixture } from "../support/contract-fixture";
import { FakeEmail } from "../support/fake-email";
import { FakePush } from "../support/fake-push";
import { FakeSms } from "../support/fake-sms";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";
import { conversationId, signedHeaders } from "../support/phonic-fixtures";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";
import { defineWorld } from "../support/scheduling-world";

const db = serviceClient();
const w = defineWorld("sysrun", { firstDay: 9 });
const run = randomUUID().slice(0, 8);
const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const nowSec = () => Math.floor(Date.now() / 1000);
const APP_BASE_URL = "https://app.example.test";

/** The fake keys a platform admin "pastes" on /admin/keys. Random per run; none is a real credential. */
const KEYS: Record<(typeof PLATFORM_SECRET_NAMES)[number], string> = {
  VAPID_PRIVATE_KEY: randomBytes(32).toString("base64url"),
  STRIPE_SECRET_KEY: `sk_test_${hex(12)}`,
  STRIPE_WEBHOOK_SECRET: `whsec_${randomBytes(24).toString("base64")}`,
  TWILIO_ACCOUNT_SID: `AC${hex(16)}`,
  TWILIO_AUTH_TOKEN: hex(16),
  TWILIO_PLATFORM_MESSAGING_SERVICE_SID: `MG${hex(16)}`,
  PHONIC_API_KEY: `phonic_${hex(16)}`,
  PHONIC_WEBHOOK_SECRET: `whsec_${randomBytes(32).toString("base64")}`,
  GOOGLE_CLIENT_ID: `${hex(8)}.apps.example.com`,
  GOOGLE_CLIENT_SECRET: `GOCSPX-${hex(12)}`,
  RESEND_API_KEY: `re_${hex(16)}`,
  EMAIL_FROM: "oiee synthetic <alerts@example.com>",
};
const WRONG_WHSEC = `whsec_${randomBytes(32).toString("base64")}`;
const CALLER = "+15550100142"; // the customer who rings and later texts
const OWNER_PHONE = `+1555019${String(Math.floor(Math.random() * 9000) + 1000)}`;

let admin: AdminPerson;
let adminClient: SupabaseClient;
let tenant: SyntheticTenant;
let other: SyntheticTenant;
let otherClient: SupabaseClient;
const extraUsers: string[] = [];
let ownerEmail = "";
let previousPlatform = "";
const savedEnv: Record<string, string | undefined> = {};
const call: { id?: string; conv: string; contactId?: string } = { conv: conversationId() };
const tenantSid = `MG${hex(16)}`;
let planBefore: { code: string; monthly_price_id: string | null; setup_price_id: string | null };

// ---------------------------------------------------------------- shared helpers
async function drain() {
  for (let i = 0; i < 10; i += 1) {
    // A failed row backs off; pull it forward so the loop sees it.
    await db.from("webhook_inbox").update({ next_attempt_at: new Date(0).toISOString() }).eq("state", "failed");
    if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) return;
  }
}
const inboxCount = async (dedupeKey: string) => (await db.from("webhook_inbox").select("id").eq("dedupe_key", dedupeKey)).data!.length;

type Conv = { id: string; agent?: { id: string }; project?: { id: string }; started_at?: string; ended_at?: string; duration_ms?: number; summary?: string; items?: Array<Record<string, unknown>> };
type Official = { event_type: string; data: { conversation: Conv; call_info?: { from_phone_number: string; to_phone_number: string } } };
/** An OFFICIAL Phonic payload (tests/fixtures/contracts/phonic), re-keyed to this run's conversation, agent and caller. */
function official(name: string): Official {
  const p = contractFixture<Official>("phonic", name);
  p.data.conversation.id = call.conv;
  if (p.data.call_info) p.data.call_info = { from_phone_number: CALLER, to_phone_number: "+15550100002" };
  return p;
}
function endedEvent(): Official {
  const p = official("webhook-conversation-ended");
  const c = p.data.conversation;
  c.agent = { id: tenant.providerAgentId };
  c.project = { id: tenant.providerProjectId };
  const start = Date.now() - 10 * 60_000;
  c.started_at = new Date(start).toISOString();
  c.duration_ms = 180_000; // three minutes of usage
  c.ended_at = new Date(start + 180_000).toISOString();
  c.summary = "SYNTHETIC: caller asked about a roof leak and then asked for the owner.";
  c.items = [...(c.items ?? []), { item_idx: 1, role: "user", live_transcript: "my roof is leaking", started_at: c.started_at, duration_ms: 2000, tool_calls: [] }];
  return p;
}
const deliverPhonic = (p: Official, secret: string) => {
  const body = JSON.stringify(p);
  return ingestPhonicWebhook(body, signedHeaders(body, secret));
};
const asOwner = () => w.owner.client;

// ---------------------------------------------------------------- set-up and tear-down
beforeAll(async () => {
  // The run is about the DASHBOARD path: nothing a provider needs may come from the environment.
  for (const name of [...PLATFORM_SECRET_NAMES, "APP_BASE_URL", "TOKEN_ENCRYPTION_KEY"]) savedEnv[name] = process.env[name];
  for (const name of PLATFORM_SECRET_NAMES) delete process.env[name];
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.APP_BASE_URL = APP_BASE_URL;
  resetServerEnvForTests();
  await db.from("platform_secrets").delete().in("name", [...PLATFORM_SECRET_NAMES]);
  invalidateConfig();

  tenant = w.tenant;
  other = await createTenant(db, "sysrun-other");
  const o = await createMemberSession(db, other.tenantId, "owner");
  otherClient = o.client;
  extraUsers.push(o.userId);
  ownerEmail = (await db.auth.admin.getUserById(w.owner.userId)).data.user!.email!;

  // The owner has asked for an email for every call that needs them (the default is the bell alone).
  const pref = await w.owner.client.rpc("notification_pref_set", { p_tenant_id: tenant.tenantId, p_kind: "call_needs_you", p_email: true });
  expect(pref.data).toMatchObject({ ok: true });

  admin = await createPlatformAdmin(db);
  adminClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const signed = await adminClient.auth.signInWithPassword({ email: admin.email, password: admin.password });
  if (signed.error) throw signed.error;
  const verified = await adminClient.auth.mfa.challengeAndVerify({ factorId: admin.factorId, code: await nextTotpCode(admin) });
  if (verified.error) throw verified.error;

  // Billing: the active plan row names the Stripe Prices (what the dashboard's checkout compares with); put them back after.
  const { data: plan, error } = await db.from("billing_plans").select("code, monthly_price_id, setup_price_id").eq("active", true).single();
  if (error) throw error;
  planBefore = plan;
  await db.from("billing_plans").update({ monthly_price_id: `price_m_${run}`, setup_price_id: `price_s_${run}` }).eq("code", plan.code);
  // The platform text sender (owner alerts): ready, on the Messaging Service the admin saved.
  previousPlatform = ownerSql("select coalesce(messaging_service_sid, '') || '|' || state || '|' || spanish_keywords_set from public.text_senders where scope = 'platform'");
}, 120_000);

afterAll(async () => {
  const [sid, state, spanish] = previousPlatform.split("|");
  if (previousPlatform) ownerSql(`update public.text_senders set state = '${state}', spanish_keywords_set = ${spanish}, messaging_service_sid = ${sid ? `'${sid}'` : "null"} where scope = 'platform'`);
  if (planBefore) await db.from("billing_plans").update({ monthly_price_id: planBefore.monthly_price_id, setup_price_id: planBefore.setup_price_id }).eq("code", planBefore.code);
  await db.from("platform_secrets").delete().in("name", [...PLATFORM_SECRET_NAMES]);
  invalidateConfig();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetServerEnvForTests();
  await deleteTenant(db, other.tenantId);
  for (const id of [...extraUsers, admin?.userId]) if (id) await db.auth.admin.deleteUser(id);
});

// ================================================================ 1. keys
describe("1. a platform admin saves the provider keys (the /admin/keys path)", () => {
  it("every one of the eleven saves, and getConfig reads each back (the environment holds none)", async () => {
    for (const name of PLATFORM_SECRET_NAMES) expect(await saveSecret(adminClient, name, KEYS[name]), name).toMatchObject({ ok: true });
    const config = await getConfig();
    for (const name of PLATFORM_SECRET_NAMES) expect(config[name], name).toBe(KEYS[name]);
  });

  it("a business owner cannot save a key", async () => {
    expect(await saveSecret(asOwner(), "RESEND_API_KEY", `re_${hex(8)}`)).toEqual({ ok: false, reason: "not_found" });
    expect((await getConfig()).RESEND_API_KEY).toBe(KEYS.RESEND_API_KEY);
  });
});

// ================================================================ 2. call
describe("2. a call: signed Phonic events (official fixtures) become a call row, transcript, summary and transfer", () => {
  it("a wrongly signed event is refused with 401 and nothing is queued", async () => {
    const res = await deliverPhonic(endedEvent(), WRONG_WHSEC);
    expect(res.status).toBe(401);
    expect(await inboxCount(`conversation.ended:${call.conv}`)).toBe(0);
  });

  it("conversation.ended, signed with the saved secret, is stored once and processed onto the right tenant", async () => {
    expect(await deliverPhonic(endedEvent(), KEYS.PHONIC_WEBHOOK_SECRET)).toEqual({ status: 200, body: { received: true, duplicate: false } });
    expect(await deliverPhonic(endedEvent(), KEYS.PHONIC_WEBHOOK_SECRET)).toEqual({ status: 200, body: { received: true, duplicate: true } });
    expect(await inboxCount(`conversation.ended:${call.conv}`)).toBe(1);
    await drain();

    const { data: row } = await db.from("calls").select("id, tenant_id, agent_id, status, caller_e164, duration_seconds, summary, contact_id").eq("provider_conversation_id", call.conv).single();
    expect(row).toMatchObject({ tenant_id: tenant.tenantId, agent_id: tenant.agentId, status: "completed", caller_e164: CALLER, duration_seconds: 180 });
    expect(row?.summary).toContain("roof leak");
    call.id = row!.id as string;
    call.contactId = row!.contact_id as string;
    const { data: turns } = await db.from("transcript_turns").select("seq, speaker, text").eq("call_id", call.id).order("seq");
    expect(turns).toEqual([
      { seq: 0, speaker: "assistant", text: "Hey, how can I help?" },
      { seq: 1, speaker: "caller", text: "my roof is leaking" },
    ]);
  });

  it("conversation.analysis and conversation.transferred (no agent in the payload) reach the same call", async () => {
    for (const name of ["webhook-conversation-analysis", "webhook-conversation-transferred"]) {
      expect((await deliverPhonic(official(name), KEYS.PHONIC_WEBHOOK_SECRET)).status).toBe(200);
    }
    await drain();
    for (const type of ["conversation.analysis", "conversation.transferred"]) {
      const { data } = await db.from("webhook_inbox").select("state, tenant_id").eq("dedupe_key", `${type}:${call.conv}`).single();
      expect(data, type).toEqual({ state: "processed", tenant_id: tenant.tenantId });
    }
    const { data: row } = await db.from("calls").select("disposition, transferred_to_e164").eq("id", call.id!).single();
    expect(row).toEqual({ disposition: "transferred", transferred_to_e164: "+15551234567" });
    const { count } = await db.from("calls").select("id", { count: "exact", head: true }).eq("provider_conversation_id", call.conv);
    expect(count).toBe(1);
  });

  it("the owner reads the call, its transcript and the transfer through their own authenticated session", async () => {
    const { data } = await asOwner().from("calls").select("id, summary, transferred_to_e164, transcript_turns(text)").eq("id", call.id!).single();
    expect(data).toMatchObject({ transferred_to_e164: "+15551234567" });
    expect(data?.transcript_turns).toHaveLength(2);
  });
});

// ================================================================ 3. customer
describe("3. the caller becomes a customer", () => {
  it("one customer, found by the caller's number, is linked to the call", async () => {
    expect(call.contactId).toBeTruthy();
    const { data } = await asOwner().from("contacts").select("id, phone_e164, merged_into_id").eq("tenant_id", tenant.tenantId);
    expect(data).toEqual([{ id: call.contactId, phone_e164: CALLER, merged_into_id: null }]);
  });
});

// ================================================================ 4. notifications
describe("4. the owner is told about the call (bell and email by their choice; text only for an urgent call, TEXTS_LIVE off)", () => {
  const sms = new FakeSms();
  const email = new FakeEmail();

  it("the transferred call raises one in-app alert, and its email goes out once through the fake", async () => {
    const { data: events } = await db.from("notification_events").select("id, kind, subject_id").eq("tenant_id", tenant.tenantId).eq("kind", "call_needs_you");
    expect(events).toEqual([{ id: expect.any(String), kind: "call_needs_you", subject_id: call.id }]);
    const { data: bell } = await asOwner().from("notifications").select("event_id, read_at").eq("tenant_id", tenant.tenantId);
    expect(bell).toEqual([{ event_id: events![0]!.id, read_at: null }]);

    const config = await getConfig();
    email.hasKey = Boolean(config.RESEND_API_KEY && config.EMAIL_FROM); // saved on the dashboard
    sms.live = config.TEXTS_LIVE === "on" && Boolean(config.TWILIO_ACCOUNT_SID && config.TWILIO_AUTH_TOKEN);
    expect(email.hasKey).toBe(true);
    expect(sms.live).toBe(false);
    // The claim takes at most 100 rows across every business, oldest first, and other specs' alerts now email by default: drain until ours is out.
    const deps = { email, push: { vapid: null, send: new FakePush().send }, appBaseUrl: config.APP_BASE_URL ?? null, send: defaultSendDeps(db, sms) };
    for (let i = 0; i < 30 && !email.delivered.some((m) => m.to === ownerEmail); i += 1) if ((await deliverNotificationsBatch({ limit: 100 }, db, deps)).claimed === 0) break;
    const mine = email.delivered.filter((m) => m.to === ownerEmail);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.text).toContain(`${APP_BASE_URL}/calls/${call.id}`);
  });

  it("an urgent call: the text is not sent while texts are off (the provider is never asked) and the owner is emailed instead", async () => {
    // The owner's phone is verified and has consented on the platform sender, which is ready on the Messaging Service the admin saved.
    ownerSql(`update public.text_senders set messaging_service_sid = '${KEYS.TWILIO_PLATFORM_MESSAGING_SERVICE_SID}', state = 'ready', spanish_keywords_set = true where scope = 'platform'`);
    ownerSql(`insert into public.member_text_phones (tenant_id, user_id, phone_e164, state, verified_at) values ('${tenant.tenantId}', '${w.owner.userId}', '${OWNER_PHONE}', 'verified', now())`);
    ownerSql(`insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, user_id, language, script_version) values (null, '${OWNER_PHONE}', 'platform', true, 'settings', '${w.owner.userId}', 'en', 'settings-v1')`);
    const raised = await db.rpc("notify_urgent_call_service", { p_tenant_id: tenant.tenantId, p_provider_conversation_id: call.conv, p_call_id: call.id, p_reason: "gas_smell", p_callback_e164: CALLER });
    expect(raised.data).toMatchObject({ created: true });

    const config = await getConfig();
    const deps = { email, push: { vapid: null, send: new FakePush().send }, appBaseUrl: config.APP_BASE_URL ?? null, send: defaultSendDeps(db, sms) };
    await deliverNotificationsBatch({ limit: 100 }, db, deps);
    await deliverNotificationsBatch({ limit: 100 }, db, deps); // the email fallback the skipped text queued
    expect(sms.calls).toHaveLength(0);
    const { data: text } = await db.from("notification_deliveries").select("status, skip_reason").eq("tenant_id", tenant.tenantId).eq("channel", "sms");
    expect(text).toEqual([{ status: "skipped", skip_reason: "not_set_up" }]);
    const urgent = email.delivered.filter((m) => m.to === ownerEmail && m.subject.startsWith("Urgent call"));
    expect(urgent).toHaveLength(1);
  });
});

// ================================================================ 5. booking
describe("5. booking from the dashboard path (voice booking is not built): offer, hold, confirm only after the calendar write", () => {
  const env = w.makeEnv();
  let staff = "";
  const slotQuery = (iso: string) => ({ appointmentTypeId: w.typeId, from: new Date(Date.parse(iso) - 3 * 3600_000).toISOString(), to: new Date(Date.parse(iso) + 3 * 3600_000).toISOString(), staffId: staff, applyLeadTime: false });

  it("a Google-connected person has free slots offered, one is held for the caller, and confirm records it only with the event on the calendar", async () => {
    staff = await env.newStaff(true);
    const when = w.slot(15);
    const report = await freeSlots(asOwner(), env.fr.resolver, tenant.tenantId, slotQuery(when));
    expect(report.externalUnavailable).toBe(false);
    expect(report.slots[staff]!.some((s) => Date.parse(s) === Date.parse(when))).toBe(true);

    const held = await holdVisit(env.deps(), { tenantId: tenant.tenantId, staffId: staff, appointmentTypeId: w.typeId, startsAt: when, contactId: call.contactId, sourceCallId: call.id });
    if (!held.ok) throw new Error(`hold refused: ${held.code}`);
    expect(held.status).toBe("held");
    expect(env.fake.eventsWithPrefix(held.id.replaceAll("-", ""))).toHaveLength(0);

    const confirmed = await confirmVisit(env.deps(), tenant.tenantId, held.id);
    expect(confirmed).toMatchObject({ ok: true, status: "confirmed", pending: false });
    expect(env.fake.event(env.calOf(staff), w.eventId(held.id))).toBeDefined();
    expect(await w.row(held.id)).toMatchObject({ status: "confirmed", contact_id: call.contactId });
  }, 60_000);

  it("a failed calendar write leaves the visit NOT confirmed, with no event on the calendar", async () => {
    const when = w.slot(18);
    const held = await holdVisit(env.deps(), { tenantId: tenant.tenantId, staffId: staff, appointmentTypeId: w.typeId, startsAt: when, contactId: call.contactId });
    if (!held.ok) throw new Error(`hold refused: ${held.code}`);
    env.fake.failAlways("create", "unknown_before_apply");
    const result = await confirmVisit(env.deps(), tenant.tenantId, held.id);
    env.fake.clearFaults();
    expect(result.ok).toBe(false);
    expect((await w.row(held.id)).status).not.toBe("confirmed");
    expect(env.fake.eventsWithPrefix(held.id.replaceAll("-", ""))).toHaveLength(0);
  }, 60_000);
});

// ================================================================ 6. billing
describe("6. billing in Stripe test mode: checkout, signed webhooks (saved secret), billing state, call usage", () => {
  const monthly = `price_m_${run}`;
  const setup = `price_s_${run}`;
  const customerId = `cus_${run}`;
  const sub: StripeSubscription = {
    id: `sub_${run}`, customerId, status: "active", pauseCollection: false, cancelAtPeriodEnd: false, canceledAt: null,
    currentPeriodStart: nowSec() - 3600, currentPeriodEnd: nowSec() + 30 * 86400, priceIds: [monthly], created: nowSec() - 3600,
  };
  const prices = new Map<string, StripePrice>();
  const invoices = new Map<string, StripeInvoice>();
  const charges = new Map<string, StripeCharge>();
  hoisted.stripe = createStrictStripeFake({
    prices: { retrieve: async (id: string) => prices.get(id)! },
    customers: { create: async (p: { tenantId: string }) => ({ id: customerId, tenantId: p.tenantId }) },
    subscriptions: { list: async () => [], retrieve: async () => sub },
    checkoutSessions: { listOpen: async () => [], create: async () => ({ id: `cs_test_${run}`, url: "https://checkout.example.test/pay", status: "open" as const }) },
    invoices: { retrieve: async (id: string) => invoices.get(id)! },
    charges: { retrieve: async (id: string) => charges.get(id)!, hasDispute: async () => false },
  }).stripe;

  const signedStripe = (type: string, object: Record<string, unknown>, secret: string) => {
    const eventId = `evt_${hex(8)}`;
    const raw = JSON.stringify({ id: eventId, object: "event", api_version: "2026-11-18.endive", created: nowSec(), livemode: false, type, data: { object } });
    const t = nowSec();
    const headers = new Headers({ "stripe-signature": `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`, "utf8").digest("hex")}` });
    return { raw, headers, eventId };
  };

  it("checkout starts through the saved Stripe key, and a wrongly signed webhook is refused with nothing queued", async () => {
    const { data: plan } = await db.from("billing_plans").select("*").eq("active", true).single();
    prices.set(monthly, { id: monthly, active: true, currency: plan!.currency, unitAmountCents: plan!.monthly_cents, type: "recurring", recurringInterval: "month", recurringIntervalCount: 1 });
    prices.set(setup, { id: setup, active: true, currency: plan!.currency, unitAmountCents: plan!.setup_cents, type: "one_time", recurringInterval: null, recurringIntervalCount: null });
    const started = await createCheckoutSession({ tenantId: tenant.tenantId, tenantName: "sysrun", successUrl: `${APP_BASE_URL}/billing?ok=1`, cancelUrl: `${APP_BASE_URL}/billing` });
    expect(started).toEqual({ ok: true, url: "https://checkout.example.test/pay" });
    expect(hoisted.realAdapterReady.length).toBeGreaterThan(0);
    expect(hoisted.realAdapterReady.every(Boolean)).toBe(true);

    const bad = signedStripe("checkout.session.completed", { id: `cs_test_${run}`, customer: customerId }, WRONG_WHSEC);
    expect((await ingestStripeWebhook(bad.raw, bad.headers)).status).toBe(401);
    expect(await inboxCount(bad.eventId)).toBe(0);
  });

  it("checkout.session.completed and invoice.paid, signed with the saved secret, make the subscription active and book the first payment", async () => {
    const { data: plan } = await db.from("billing_plans").select("monthly_cents, setup_cents, currency").eq("active", true).single();
    const line = (priceId: string, cents: number) => ({ id: `il_${hex(6)}`, priceId, amountCents: cents, subtotalCents: cents, discountCents: 0, taxCents: 0 });
    const total = plan!.monthly_cents + plan!.setup_cents;
    const invoice: StripeInvoice = {
      id: `in_${run}`, customerId, subscriptionId: sub.id, status: "paid", billingReason: "subscription_create", currency: plan!.currency, amountPaidCents: total, paidAt: nowSec() - 60,
      lines: [line(monthly, plan!.monthly_cents), line(setup, plan!.setup_cents)], payments: [{ paymentIntentId: `pi_${run}`, chargeId: `ch_${run}`, status: "paid" }],
    };
    invoices.set(invoice.id, invoice);
    charges.set(`ch_${run}`, { id: `ch_${run}`, amountCents: total, amountCapturedCents: total, amountRefundedCents: 0, currency: plan!.currency, disputed: false, paymentIntentId: `pi_${run}`, customerId });

    const checkout = signedStripe("checkout.session.completed", { id: `cs_test_${run}`, customer: customerId, subscription: sub.id, client_reference_id: tenant.tenantId, payment_status: "paid" }, KEYS.STRIPE_WEBHOOK_SECRET);
    const paid = signedStripe("invoice.paid", { id: invoice.id, customer: customerId, billing_reason: "subscription_create" }, KEYS.STRIPE_WEBHOOK_SECRET);
    for (const e of [checkout, paid]) expect(await ingestStripeWebhook(e.raw, e.headers)).toEqual({ status: 200, body: { received: true, duplicate: false } });
    await drain();

    const { data: subs } = await db.from("billing_subscriptions").select("stripe_subscription_id, status").eq("tenant_id", tenant.tenantId);
    expect(subs).toEqual([{ stripe_subscription_id: sub.id, status: "active" }]);
    const { data: payments } = await db.from("billing_payments").select("stripe_invoice_id, setup_line_cents").eq("tenant_id", tenant.tenantId);
    expect(payments).toEqual([{ stripe_invoice_id: invoice.id, setup_line_cents: plan!.setup_cents }]);
    // What the owner sees on /billing: the state is derived from the subscription.
    const page = await loadBillingPage(tenant.tenantId, { client: asOwner() });
    expect(page).toMatchObject({ state: "active", hasCustomer: true, connected: true });
  });

  it("the call's minutes are booked as usage in the subscription's period", async () => {
    const result = await createUsageStore(db).bookCalls(tenant.tenantId, 200);
    expect(result.booked).toBeGreaterThanOrEqual(1);
    const { data: period } = await db.from("usage_periods").select("used_seconds").eq("tenant_id", tenant.tenantId).single();
    expect(Number(period?.used_seconds)).toBe(180);
    const page = await loadBillingPage(tenant.tenantId, { client: asOwner() });
    expect(page.usage).toMatchObject({ usedMinutes: 3 });
  });
});

// ================================================================ 7. inbound text
describe("7. an inbound text: signed with the saved Twilio auth token, stored on the right business", () => {
  const path = "/api/webhooks/twilio/inbound";
  const form = (sid: string) => ({ MessageSid: sid, SmsMessageSid: sid, MessagingServiceSid: tenantSid, From: CALLER, To: "+15550100003", Body: "Can you come an hour earlier?", NumMedia: "0" });
  const encode = (params: Record<string, string>) => new URLSearchParams(params).toString();

  it("a text signed with another token is refused with 401 and nothing is queued", async () => {
    const sid = `SM${hex(16)}`;
    const params = form(sid);
    const res = await ingestTwilioWebhook({ kind: "inbound", rawBody: encode(params), headers: new Headers({ "x-twilio-signature": getExpectedTwilioSignature(hex(16), `${APP_BASE_URL}${path}`, params) }), pathname: path, search: "" });
    expect(res.status).toBe(401);
    expect(await inboxCount(`inbound:${sid}`)).toBe(0);
  });

  it("a text signed with the saved token is queued, processed, and raises a reply notice for the tenant that owns the sender; its body is not kept in the inbox payload", async () => {
    ownerSql(`insert into public.text_senders (scope, tenant_id, messaging_service_sid, state, spanish_keywords_set) values ('tenant', '${tenant.tenantId}', '${tenantSid}', 'ready', true)`);
    const sid = `SM${hex(16)}`;
    const params = form(sid);
    const signature = getExpectedTwilioSignature(KEYS.TWILIO_AUTH_TOKEN, `${APP_BASE_URL}${path}`, params);
    const res = await ingestTwilioWebhook({ kind: "inbound", rawBody: encode(params), headers: new Headers({ "x-twilio-signature": signature }), pathname: path, search: "" });
    expect(res).toEqual({ status: 200 });
    const { data: queued } = await db.from("webhook_inbox").select("payload").eq("dedupe_key", `inbound:${sid}`).single();
    expect(JSON.stringify(queued)).not.toContain("an hour earlier");
    await drain();

    const { data: reply } = await db.from("notification_events").select("tenant_id, kind, phone_e164").eq("dedupe_key", `customer_replied:${sid}`);
    expect(reply).toEqual([{ tenant_id: tenant.tenantId, kind: "customer_replied", phone_e164: CALLER }]);
    const { data: inbox } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `inbound:${sid}`).single();
    expect(inbox?.state).toBe("processed");
  });
});

// ================================================================ 8. isolation
describe("8. a second business sees none of the first business's rows", () => {
  it("through an authenticated client, every table that the run wrote reads empty", async () => {
    // Positive control: the first business's owner sees its own rows.
    expect((await asOwner().from("calls").select("id")).data!.length).toBeGreaterThan(0);
    for (const table of ["calls", "transcript_turns", "contacts", "appointments", "notifications", "billing_subscriptions", "billing_payments", "usage_periods", "usage_entries"]) {
      const { data, error } = await otherClient.from(table).select("*");
      expect(error, table).toBeNull();
      expect(data, table).toEqual([]); // L-008: under an RLS-limited role a global read IS the assertion
    }
  });

  it("the second business cannot save a provider key either, and the first business's call is unreachable by id", async () => {
    expect(await saveSecret(otherClient, "RESEND_API_KEY", `re_${hex(8)}`)).toEqual({ ok: false, reason: "not_found" });
    expect((await otherClient.from("calls").select("id").eq("id", call.id!)).data).toEqual([]);
  });
});
