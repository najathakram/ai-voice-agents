/**
 * Q56: a customer deleted soon after a call stays deleted. The real ingest, process, reconcile and tool functions run against
 * the local database; only the phone service is fake. After "Delete this customer's records", a replayed webhook, a
 * reconcile pass, a late analysis event and a tool call for the same conversation leave no name, number, transcript or job
 * anywhere, and billing usage for a kept blank call is still counted once. Synthetic tenant (L-008): every query is about
 * this file's own conversation ids.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { runReconcile, supabaseReconcileStore } from "@/modules/calls/reconcile";
import { FakePhonic, fakeConversation } from "../support/fake-phonic";
import { contractFixture } from "../support/contract-fixture";
import { conversationId, signedHeaders } from "../support/phonic-fixtures";
import { openOwnerSession } from "../support/owner-sql";
import { pidOf, waitBlocked } from "../support/concurrency";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
let tenant: SyntheticTenant;
let owner: Awaited<ReturnType<typeof createMemberSession>>;
let n = 0;

type Fixture = { event_type: string; data: { conversation: { id: string; agent?: { id: string }; project?: { id: string } }; call_info?: { from_phone_number?: string } } };

beforeAll(async () => {
  tenant = await createTenant(db, "deleted-calls");
  owner = await createMemberSession(db, tenant.tenantId, "owner");
});
afterAll(async () => {
  await deleteTenant(db, tenant.tenantId);
  await db.auth.admin.deleteUser(owner.userId);
});

function official(name: string, conv: string, mapped: boolean, phone?: string): Fixture {
  const payload = contractFixture<Fixture>("phonic", name);
  payload.data.conversation.id = conv;
  if (mapped) {
    payload.data.conversation.agent = { id: tenant.providerAgentId };
    payload.data.conversation.project = { id: tenant.providerProjectId };
  }
  if (phone && payload.data.call_info) payload.data.call_info.from_phone_number = phone;
  return payload;
}
async function deliver(payload: Fixture) {
  const body = JSON.stringify(payload);
  return ingestPhonicWebhook(body, signedHeaders(body, secret));
}
/** The same signed webhook sent again: its queue row (payload dropped once processed) is made pending with the body restored. */
async function replay(type: string, conv: string, payload: Fixture) {
  must(await db.from("webhook_inbox").update({ state: "pending", attempts: 0, payload, next_attempt_at: new Date(Date.now() - 1000).toISOString(), locked_until: null, claim_token: null }).eq("dedupe_key", `${type}:${conv}`).select("id"), "requeue");
}
async function drain() {
  for (let i = 0; i < 10; i += 1) if ((await processInboxBatch({ batch: 50 }, db)).claimed === 0) return;
}
const must = <T>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
  if (r.error || r.data === null) throw new Error(`${what}: ${r.error?.message ?? "no row"}`);
  return r.data as NonNullable<T>;
};

/** A call that arrived by the real webhook path, linked to its customer, with a usage entry when asked. */
async function arrived(opts: { usage?: boolean } = {}) {
  n += 1;
  const conv = conversationId();
  const phone = `+1555019${String(7000 + n + (Date.now() % 900)).padStart(4, "0")}`;
  const sent = official("webhook-conversation-ended", conv, true, phone);
  expect((await deliver(sent)).status).toBe(200);
  await drain();
  const call = must(await db.from("calls").select("id, contact_id, caller_e164, summary").eq("provider_conversation_id", conv).single(), "call");
  expect(call.contact_id).not.toBeNull();
  if (opts.usage) {
    const sub = await billingFor(tenant.tenantId);
    must(await db.from("usage_entries").insert({ tenant_id: tenant.tenantId, period_id: sub.periodId, call_id: call.id, kind: "call", billable_seconds: 60 }).select("id"), "usage");
  }
  return { conv, phone, sent, callId: call.id as string, contactId: call.contact_id as string };
}

let billing: { periodId: string } | null = null;
async function billingFor(tenantId: string) {
  if (billing) return billing;
  const customer = must(await db.from("billing_customers").insert({ tenant_id: tenantId, stripe_customer_id: `cus_${randomUUID().slice(0, 8)}` }).select("id").single(), "customer").id;
  const sub = must(
    await db.from("billing_subscriptions").insert({ tenant_id: tenantId, customer_id: customer, stripe_subscription_id: `sub_${randomUUID().slice(0, 8)}`, plan_code: "standard", status: "active", stripe_updated_at: new Date().toISOString() }).select("id").single(),
    "subscription",
  ).id;
  const periodId = must(
    await db.from("usage_periods").insert({ tenant_id: tenantId, subscription_id: sub, period_start: new Date(Date.now() - 10 * 86_400_000).toISOString(), period_end: new Date(Date.now() + 20 * 86_400_000).toISOString(), plan_code: "standard", allowance_minutes: 100, overage_cents_per_minute: 10, rounding: "period_ceil" }).select("id").single(),
    "period",
  ).id;
  billing = { periodId };
  return billing;
}

const deleteIt = async (contactId: string) => {
  const r = await owner.client.rpc("contact_delete_records", { p_tenant_id: tenant.tenantId, p_contact_id: contactId });
  expect(r.error).toBeNull();
  expect(r.data).not.toBeNull();
};

/** Everything that could carry the caller's name, number or words, for one conversation. */
async function traces(conv: string, phone: string, callId: string) {
  const t = tenant.tenantId;
  const count = async (table: string, where: Record<string, string>) => {
    let q = db.from(table).select("*", { count: "exact", head: true });
    for (const [k, v] of Object.entries(where)) q = q.eq(k, v);
    const { count: c, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    return c ?? 0;
  };
  return {
    calls: await count("calls", { provider_conversation_id: conv }),
    contacts: await count("contacts", { tenant_id: t, phone_e164: phone }),
    turns: await count("transcript_turns", { call_id: callId }),
    leads: await count("leads", { source_conversation_id: conv }),
    intents: await count("conversation_intents", { provider_conversation_id: conv }),
    alerts: await count("notification_events", { provider_conversation_id: conv }),
    tools: await count("tool_calls", { provider_conversation_id: conv }),
  };
}
const NONE = { calls: 0, contacts: 0, turns: 0, leads: 0, intents: 0, alerts: 0, tools: 0 };

describe("a deleted call stays deleted (Q56)", () => {
  it("[X] a replayed webhook after the delete writes nothing and is simply finished", async () => {
    const c = await arrived();
    expect((await traces(c.conv, c.phone, c.callId)).calls).toBe(1);
    await deleteIt(c.contactId);
    expect(await traces(c.conv, c.phone, c.callId)).toEqual(NONE);
    // Its queued recording copy is finished with it, so it cannot wait in front of other businesses' copies.
    const job = must(await db.from("webhook_inbox").select("state").eq("dedupe_key", `recording.copy:${c.conv}`).single(), "copy job");
    expect(job.state).toBe("processed");
    // The same event comes back: the queue row is made pending again, as a redelivery or an operator requeue would.
    await replay("conversation.ended", c.conv, c.sent);
    await drain();
    expect(await traces(c.conv, c.phone, c.callId)).toEqual(NONE);
    const row = must(await db.from("webhook_inbox").select("state").eq("dedupe_key", `conversation.ended:${c.conv}`).single(), "inbox");
    expect(row.state).toBe("processed");
  });

  it("[X] a reconcile pass sees the call in the phone service's list and leaves it alone, without even asking for it", async () => {
    const c = await arrived();
    await deleteIt(c.contactId);
    const started = new Date(Date.now() - 40 * 60_000);
    const phonic = new FakePhonic().add(fakeConversation({ id: c.conv, agentId: tenant.providerAgentId, projectId: tenant.providerProjectId, startedAt: started, endedAgoMs: 20 * 60_000, from: c.phone }));
    const scope = `conversations:${tenant.providerProjectId}`;
    must(await db.from("provider_sync_state").upsert({ provider: "phonic", scope, slice_start: new Date(Date.now() - 45 * 60_000).toISOString(), cursor_at: new Date(Date.now() - 45 * 60_000).toISOString(), page_cursor: null }, { onConflict: "provider,scope" }).select("scope"), "cursor");
    // The shared stack has one reconcile lease: another builder may hold it, so wait and try again.
    let ran = await runReconcile({ store: supabaseReconcileStore(db), phonic });
    for (let i = 0; ran.skipped && i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 3000));
      ran = await runReconcile({ store: supabaseReconcileStore(db), phonic });
    }
    expect(ran.skipped).toBe(false);
    await drain();
    expect(await traces(c.conv, c.phone, c.callId)).toEqual(NONE);
    expect(phonic.getCount(c.conv)).toBe(0);
    const queued = must(await db.from("webhook_inbox").select("id").eq("dedupe_key", `reconcile.ended:${c.conv}`), "inbox");
    expect(queued).toHaveLength(0);
    await db.from("provider_sync_state").delete().eq("provider", "phonic").eq("scope", scope);
  }, 120_000);

  it("[X] a late analysis event (no agent in it) is finished, not retried into a dead row, and writes nothing", async () => {
    const c = await arrived();
    await deleteIt(c.contactId);
    expect((await deliver(official("webhook-conversation-analysis", c.conv, false))).status).toBe(200);
    await drain();
    expect(await traces(c.conv, c.phone, c.callId)).toEqual(NONE);
    const row = must(await db.from("webhook_inbox").select("state, last_error").eq("dedupe_key", `conversation.analysis:${c.conv}`).single(), "inbox");
    expect(row).toMatchObject({ state: "processed", last_error: null });
  });

  it("[X] a tool call for the deleted conversation (job, callback, intent, ordinary alert) is refused and leaves nothing behind", async () => {
    const c = await arrived();
    await deleteIt(c.contactId);
    const t = tenant.tenantId;
    const lead = await db.rpc("lead_upsert_for_conversation_service", { p_tenant_id: t, p_conversation_id: c.conv, p_caller_e164: c.phone, p_fields: { name: "Synthetic Late", scope: "gutters" } });
    expect(lead.error?.message).toContain("conversation_deleted");
    const begin = await db.rpc("tool_call_begin_service", { p_tenant_id: t, p_conversation_id: c.conv, p_tool: "lead", p_request_key: "late", p_lang: "en", p_topic: null });
    expect(begin.error?.message).toContain("conversation_deleted");
    const intent = await db.from("conversation_intents").insert({ tenant_id: t, provider_conversation_id: c.conv, kind: "text_consent", phone_e164: c.phone, granted: true });
    expect(intent.error?.message).toContain("conversation_deleted");
    const alert = await db.from("notification_events").insert({ tenant_id: t, kind: "customer_replied", subject_type: "call", subject_id: c.callId, urgent: false, dedupe_key: `late-${c.conv}`, provider_conversation_id: c.conv, phone_e164: c.phone });
    expect(alert.error?.message).toContain("conversation_deleted");
    expect(await traces(c.conv, c.phone, c.callId)).toEqual(NONE);
  });

  it("[X] billing usage on a blank call stays counted once, and a replay does not refill it or show it to the business", async () => {
    const c = await arrived({ usage: true });
    await deleteIt(c.contactId);
    const blank = must(await db.from("calls").select("caller_e164, summary, contact_id, recording_state").eq("id", c.callId).single(), "blank");
    expect(blank).toMatchObject({ caller_e164: null, summary: null, contact_id: null, recording_state: "deleted" });
    await replay("conversation.ended", c.conv, c.sent);
    await drain();
    const after = must(await db.from("calls").select("caller_e164, summary, contact_id").eq("id", c.callId).single(), "after");
    expect(after).toEqual({ caller_e164: null, summary: null, contact_id: null });
    expect((await traces(c.conv, c.phone, c.callId)).turns).toBe(0);
    expect((await traces(c.conv, c.phone, c.callId)).contacts).toBe(0);
    const entries = must(await db.from("usage_entries").select("billable_seconds").eq("call_id", c.callId), "usage");
    expect(entries).toEqual([{ billable_seconds: 60 }]);
    // The business sees no call here: not in its list, not by id.
    const seen = must(await owner.client.from("calls").select("id").eq("tenant_id", tenant.tenantId).eq("id", c.callId), "member read");
    expect(seen).toEqual([]);
  });

  it("[X] a gas smell raised after the owner deleted the customer (still on the phone) is told, with no number, name or words in it", async () => {
    const c = await arrived();
    await deleteIt(c.contactId);
    const t = tenant.tenantId;
    const intent = await db.rpc("urgent_intent_service", { p_tenant_id: t, p_conversation_id: c.conv, p_reason: "gas_smell" });
    expect(intent.error).toBeNull();
    // The tool's alert, and the ingest step that runs it again with the number: both are accepted and carry neither the number nor a call link.
    for (let i = 0; i < 2; i += 1) {
      const raised = await db.rpc("notify_urgent_call_service", { p_tenant_id: t, p_provider_conversation_id: c.conv, p_call_id: null, p_reason: "gas_smell", p_callback_e164: c.phone });
      expect(raised.error).toBeNull();
    }
    const alerts = must(await db.from("notification_events").select("*").eq("provider_conversation_id", c.conv), "alerts");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ kind: "urgent_call", urgent: true, reason: "gas_smell", phone_e164: null, subject_id: null });
    expect(JSON.stringify(alerts)).not.toContain(c.phone.slice(1));
    const intents = must(await db.from("conversation_intents").select("call_id, callback_e164, phone_e164, reason").eq("provider_conversation_id", c.conv), "intents");
    expect(intents).toEqual([{ call_id: null, callback_e164: null, phone_e164: null, reason: "gas_smell" }]);
    // None of the caller's name, number or words came back.
    expect(await traces(c.conv, c.phone, c.callId)).toEqual({ ...NONE, alerts: 1, intents: 1 });
  });

  it("[X] a call that exists but is not linked to its customer yet is deleted with them, and linking it later makes nothing", async () => {
    const c = await arrived();
    const t = tenant.tenantId;
    const conv2 = conversationId();
    const unlinked = must(await db.from("calls").insert({ tenant_id: t, agent_id: tenant.agentId, provider: "phonic", provider_conversation_id: conv2, caller_e164: c.phone, status: "in_progress", started_at: new Date().toISOString() }).select("id").single(), "unlinked").id as string;
    const other = await createTenant(db, "deleted-calls-b");
    try {
      const theirs = must(await db.from("calls").insert({ tenant_id: other.tenantId, agent_id: other.agentId, provider: "phonic", provider_conversation_id: conversationId(), caller_e164: c.phone, status: "in_progress", started_at: new Date().toISOString() }).select("id").single(), "other").id as string;
      await deleteIt(c.contactId);
      expect((await traces(conv2, c.phone, unlinked)).calls).toBe(0);
      // The step that links a call to its customer runs now: there is no call, so it makes no customer.
      await db.rpc("link_conversation_artifacts_service", { p_tenant_id: t, p_call_id: unlinked });
      expect((await traces(conv2, c.phone, unlinked)).contacts).toBe(0);
      expect(must(await db.from("calls").select("id").eq("id", theirs), "theirs")).toHaveLength(1);
    } finally {
      await deleteTenant(db, other.tenantId);
    }
  });

  it("[X] a finished call the billing job has not booked yet is still billed once after the delete", async () => {
    const bill = await createTenant(db, "deleted-calls-bill");
    const boss = await createMemberSession(db, bill.tenantId, "owner");
    try {
      const customer = must(await db.from("billing_customers").insert({ tenant_id: bill.tenantId, stripe_customer_id: `cus_${randomUUID().slice(0, 8)}` }).select("id").single(), "customer").id;
      const from = new Date(Date.now() - 10 * 86_400_000).toISOString();
      const sub = must(await db.from("billing_subscriptions").insert({ tenant_id: bill.tenantId, customer_id: customer, stripe_subscription_id: `sub_${randomUUID().slice(0, 8)}`, plan_code: "standard", status: "active", stripe_updated_at: new Date().toISOString(), usage_start_at: from, usage_cursor_at: from }).select("id").single(), "sub").id;
      must(await db.from("usage_periods").insert({ tenant_id: bill.tenantId, subscription_id: sub, period_start: from, period_end: new Date(Date.now() + 20 * 86_400_000).toISOString(), plan_code: "standard", allowance_minutes: 100, overage_cents_per_minute: 10, rounding: "period_ceil" }).select("id"), "period");
      n += 1;
      const phone = `+1555018${String(1000 + n + (Date.now() % 800)).padStart(4, "0")}`;
      const contact = must(await db.from("contacts").insert({ tenant_id: bill.tenantId, name: "Synthetic Billed", phone_e164: phone }).select("id").single(), "contact").id as string;
      const started = new Date(Date.now() - 3 * 3_600_000).toISOString();
      const call = must(await db.from("calls").insert({ tenant_id: bill.tenantId, agent_id: bill.agentId, provider: "phonic", provider_conversation_id: conversationId(), caller_e164: phone, contact_id: contact, summary: "Synthetic billed call", status: "completed", started_at: started, ended_at: new Date(Date.now() - 3 * 3_600_000 + 125_000).toISOString(), duration_seconds: 125 }).select("id").single(), "call").id as string;
      const r = await boss.client.rpc("contact_delete_records", { p_tenant_id: bill.tenantId, p_contact_id: contact });
      expect(r.error).toBeNull();
      // Kept as a blank entry for the billing job, with nothing of the caller.
      expect(must(await db.from("calls").select("caller_e164, summary, contact_id, duration_seconds, status").eq("id", call).single(), "blank")).toEqual({ caller_e164: null, summary: null, contact_id: null, duration_seconds: 125, status: "completed" });
      for (let i = 0; i < 2; i += 1) expect((await db.rpc("usage_book_calls", { p_tenant_id: bill.tenantId })).error).toBeNull();
      expect(must(await db.from("usage_entries").select("billable_seconds").eq("call_id", call), "usage")).toEqual([{ billable_seconds: 125 }]);
    } finally {
      await deleteTenant(db, bill.tenantId);
      await db.auth.admin.deleteUser(boss.userId);
    }
  });

  it("another customer's call, from the same webhooks, is untouched", async () => {
    const keep = await arrived();
    const gone = await arrived();
    await deleteIt(gone.contactId);
    await replay("conversation.ended", keep.conv, keep.sent);
    await replay("conversation.ended", gone.conv, gone.sent);
    await drain();
    const t = await traces(keep.conv, keep.phone, keep.callId);
    expect(t.calls).toBe(1);
    expect(t.contacts).toBe(1);
    expect(t.turns).toBeGreaterThan(0);
    expect(await traces(gone.conv, gone.phone, gone.callId)).toEqual(NONE);
  });
});

describe("a write already running when the delete begins cannot undo it (Q56 overlap)", () => {
  /** The delete holds its locks in one psql session; `act` starts in this process and must wait behind it; then the delete commits. */
  async function whileDeleteHolds(c: { contactId: string }, act: () => Promise<unknown>) {
    const holder = openOwnerSession();
    const probe = openOwnerSession();
    try {
      const claims = JSON.stringify({ sub: owner.userId, role: "authenticated" });
      const began = await holder.send(`begin; set local role authenticated; select set_config('request.jwt.claims', '${claims}', true); select public.contact_delete_records('${tenant.tenantId}', '${c.contactId}') is not null;`);
      expect(began.error).toBeNull();
      const pid = await pidOf(holder);
      const running = act();
      expect(await waitBlocked(probe, pid, 1, 5000)).toBe(true); // it really queued behind the delete
      expect((await holder.send("commit;")).error).toBeNull();
      return await running;
    } finally {
      holder.close();
      probe.close();
    }
  }
  const snapshot = async (c: { conv: string; phone: string }) =>
    await db.rpc("apply_call_snapshot", {
      p_tenant_id: tenant.tenantId, p_agent_id: tenant.agentId, p_provider_conversation_id: c.conv,
      p_call: { caller_e164: c.phone, status: "completed", summary: "Synthetic late summary", started_at: new Date(Date.now() - 600_000).toISOString(), ended_at: new Date().toISOString(), duration_seconds: 60 },
      p_turns: [{ seq: 1, speaker: "caller", text: "late words" }], p_full: true, p_event_at: new Date().toISOString(),
    });

  it("[X] a snapshot waiting on a plain call's delete writes nothing after it", async () => {
    const c = await arrived();
    const r = (await whileDeleteHolds(c, () => snapshot(c))) as { data: unknown; error: unknown };
    expect(r.error).toBeNull();
    expect(r.data).toBeNull();
    expect(await traces(c.conv, c.phone, c.callId)).toEqual(NONE);
  }, 60_000);

  it("[X] a snapshot waiting on a blank call's delete leaves it blank, usage once", async () => {
    const c = await arrived({ usage: true });
    await whileDeleteHolds(c, () => snapshot(c));
    const after = must(await db.from("calls").select("caller_e164, summary, contact_id").eq("id", c.callId).single(), "after");
    expect(after).toEqual({ caller_e164: null, summary: null, contact_id: null });
    expect((await traces(c.conv, c.phone, c.callId)).turns).toBe(0);
    expect(must(await db.from("usage_entries").select("billable_seconds").eq("call_id", c.callId), "usage")).toEqual([{ billable_seconds: 60 }]);
  }, 60_000);

  it("[X] a tool-made callback waiting on the delete is refused and leaves no intent or job", async () => {
    const c = await arrived();
    const r = (await whileDeleteHolds(c, () =>
      Promise.resolve(db.rpc("callback_request_service", { p_tenant_id: tenant.tenantId, p_conversation_id: c.conv, p_reason: "late", p_best_time: null, p_callback_e164: c.phone })),
    )) as { error: { message: string } | null };
    expect(r.error?.message).toContain("conversation_deleted");
    expect(await traces(c.conv, c.phone, c.callId)).toEqual(NONE);
  }, 60_000);
});

