/**
 * Receptionist link (S3-A): link_conversation_artifacts_service sets language, urgency, follow-up and disposition
 * from OUR tool_calls, intents and jobs, only for the tenant's own conversation. Local Supabase stack, synthetic
 * tenants and 555-01xx numbers; every row asserted on belongs to this file's tenants (L-008).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
let a: SyntheticTenant;
let b: SyntheticTenant;
let seq = 0;

beforeAll(async () => {
  a = await createTenant(db, "link-a");
  b = await createTenant(db, "link-b");
});

afterAll(async () => {
  await deleteTenant(db, a.tenantId);
  await deleteTenant(db, b.tenantId);
});

type Disposition = "unknown" | "transferred" | "booked";

async function makeCall(t: SyntheticTenant, opts: { disposition?: Disposition; callerE164?: string | null } = {}) {
  const conv = conversationId();
  const { data, error } = await db
    .from("calls")
    .insert({
      tenant_id: t.tenantId,
      agent_id: t.agentId,
      provider_conversation_id: conv,
      status: "completed",
      disposition: opts.disposition ?? "unknown",
      caller_e164: opts.callerE164 ?? null,
    })
    .select("id")
    .single();
  if (error) throw error;
  return { id: data.id as string, conv };
}

async function toolCall(
  t: SyntheticTenant,
  conv: string,
  row: { tool?: string; lang: "en" | "es"; status?: string; reason?: string | null },
) {
  seq += 1;
  const { error } = await db.from("tool_calls").insert({
    tenant_id: t.tenantId,
    provider_conversation_id: conv,
    tool: row.tool ?? "knowledge",
    request_key: `rk-${seq}-${randomUUID().slice(0, 8)}`,
    lang: row.lang,
    status: row.status ?? "ok",
    reason: row.reason ?? null,
  });
  if (error) throw error;
}

async function link(t: SyntheticTenant, callId: string) {
  const { data, error } = await db.rpc(SERVICE_RPC.linkConversationArtifacts, { p_tenant_id: t.tenantId, p_call_id: callId });
  expect(error).toBeNull();
  return data as boolean;
}

async function callRow(callId: string) {
  const { data, error } = await db
    .from("calls")
    .select("language, urgency, disposition, follow_up_status")
    .eq("id", callId)
    .single();
  if (error) throw error;
  return data;
}

async function leadFor(t: SyntheticTenant, conv: string) {
  const { data, error } = await db
    .from("leads")
    .select("id, source_call_id, next_step, next_step_due")
    .eq("tenant_id", t.tenantId)
    .eq("source_conversation_id", conv)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Today in the tenant's time zone (createTenant uses the table default, America/New_York). */
function todayNewYork(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

describe("language comes from our tool_calls, never from a summary", () => {
  it("any es call gives es, even when en calls came too", async () => {
    const call = await makeCall(a);
    await toolCall(a, call.conv, { lang: "en" });
    await toolCall(a, call.conv, { tool: "pricing", lang: "es" });
    expect(await link(a, call.id)).toBe(true);
    expect((await callRow(call.id)).language).toBe("es");
  });

  it("only en calls give en; no calls give null", async () => {
    const withEn = await makeCall(a);
    await toolCall(a, withEn.conv, { lang: "en" });
    const none = await makeCall(a);
    await link(a, withEn.id);
    await link(a, none.id);
    expect((await callRow(withEn.id)).language).toBe("en");
    expect((await callRow(none.id)).language).toBeNull();
  });

  it("a Spanish call whose only answers were no_translation stays unknown, not info_only", async () => {
    const call = await makeCall(a);
    await toolCall(a, call.conv, { lang: "es", status: "unavailable", reason: "no_translation" });
    await link(a, call.id);
    expect(await callRow(call.id)).toMatchObject({ language: "es", disposition: "unknown" });
  });

  it("a served knowledge or pricing answer makes an unknown call info_only", async () => {
    const call = await makeCall(a);
    await toolCall(a, call.conv, { lang: "en", status: "ok" });
    await link(a, call.id);
    expect((await callRow(call.id)).disposition).toBe("info_only");
  });
});

describe("tenant isolation", () => {
  it("tenant B intents and tool calls with the same conversation id are not attached to tenant A's call", async () => {
    const call = await makeCall(a);
    const { error: intentError } = await db
      .from("conversation_intents")
      .insert({ tenant_id: b.tenantId, provider_conversation_id: call.conv, kind: "urgent", reason: "gas_smell" });
    expect(intentError).toBeNull();
    await toolCall(b, call.conv, { lang: "es" });
    await link(a, call.id);

    expect(await callRow(call.id)).toMatchObject({ urgency: "normal", language: null, disposition: "unknown" });
    const { data: intents } = await db
      .from("conversation_intents")
      .select("call_id")
      .eq("tenant_id", b.tenantId)
      .eq("provider_conversation_id", call.conv);
    expect(intents).toEqual([{ call_id: null }]);
  });

  it("linking a call under the wrong tenant does nothing and says so", async () => {
    const call = await makeCall(a);
    expect(await link(b, call.id)).toBe(false);
  });
});

describe("urgent and callback", () => {
  it("an urgent intent sets calls.urgency to urgent and attaches the intent to the call", async () => {
    const call = await makeCall(a);
    const { data: isNew } = await db.rpc(SERVICE_RPC.urgentIntent, {
      p_tenant_id: a.tenantId,
      p_conversation_id: call.conv,
      p_reason: "gas_smell",
    });
    expect(isNew).toBe(true);
    await link(a, call.id);
    expect((await callRow(call.id)).urgency).toBe("urgent");
    const { data: intents } = await db
      .from("conversation_intents")
      .select("call_id")
      .eq("tenant_id", a.tenantId)
      .eq("provider_conversation_id", call.conv);
    expect(intents).toEqual([{ call_id: call.id }]);
  });

  it("a callback intent sets needs_action, callback_requested and Call back due today when the next step is empty", async () => {
    const call = await makeCall(a, { callerE164: "+15550190001" });
    const { data: leadId } = await db.rpc(SERVICE_RPC.leadUpsertForConversation, {
      p_tenant_id: a.tenantId,
      p_conversation_id: call.conv,
      p_caller_e164: "+15550190001",
      p_fields: { name: "Pat Rivera", scope: "Roof leak" },
    });
    expect(leadId).toBeTruthy();
    await db.rpc(SERVICE_RPC.callbackRequest, {
      p_tenant_id: a.tenantId,
      p_conversation_id: call.conv,
      p_reason: "Wants a quote",
      p_best_time: null,
      p_callback_e164: null,
    });
    await link(a, call.id);

    expect(await callRow(call.id)).toMatchObject({ follow_up_status: "needs_action", disposition: "callback_requested" });
    const lead = await leadFor(a, call.conv);
    expect(lead).toMatchObject({ id: leadId, source_call_id: call.id, next_step: "Call back", next_step_due: todayNewYork() });
  });

  it("keeps a next step a person already set, and does not reopen a follow-up that was marked done", async () => {
    const call = await makeCall(a, { callerE164: "+15550190002" });
    const { data: leadId } = await db.rpc(SERVICE_RPC.leadUpsertForConversation, {
      p_tenant_id: a.tenantId,
      p_conversation_id: call.conv,
      p_caller_e164: "+15550190002",
      p_fields: {},
    });
    await db.from("leads").update({ next_step: "Visit on Friday", next_step_due: "2027-01-08" }).eq("id", leadId as string);
    await db.rpc(SERVICE_RPC.callbackRequest, {
      p_tenant_id: a.tenantId,
      p_conversation_id: call.conv,
      p_reason: null,
      p_best_time: null,
      p_callback_e164: null,
    });
    await link(a, call.id);
    expect(await leadFor(a, call.conv)).toMatchObject({ next_step: "Visit on Friday", next_step_due: "2027-01-08" });

    await db.from("calls").update({ follow_up_status: "done" }).eq("id", call.id);
    await link(a, call.id);
    expect((await callRow(call.id)).follow_up_status).toBe("done");
  });
});

describe("disposition precedence", () => {
  it("callback beats lead; lead beats info_only; a transferred call stays transferred without them", async () => {
    const both = await makeCall(a, { callerE164: "+15550190003" });
    await db.rpc(SERVICE_RPC.leadUpsertForConversation, { p_tenant_id: a.tenantId, p_conversation_id: both.conv, p_caller_e164: "+15550190003", p_fields: {} });
    await db.rpc(SERVICE_RPC.callbackRequest, { p_tenant_id: a.tenantId, p_conversation_id: both.conv, p_reason: null, p_best_time: null, p_callback_e164: null });
    await toolCall(a, both.conv, { lang: "en" });
    await link(a, both.id);
    expect((await callRow(both.id)).disposition).toBe("callback_requested");

    const leadOnly = await makeCall(a, { callerE164: "+15550190004" });
    await db.rpc(SERVICE_RPC.leadUpsertForConversation, { p_tenant_id: a.tenantId, p_conversation_id: leadOnly.conv, p_caller_e164: "+15550190004", p_fields: {} });
    await toolCall(a, leadOnly.conv, { lang: "en" });
    await link(a, leadOnly.id);
    expect((await callRow(leadOnly.id)).disposition).toBe("lead_captured");

    const moved = await makeCall(a, { disposition: "transferred" });
    await toolCall(a, moved.conv, { lang: "en" });
    await link(a, moved.id);
    expect((await callRow(moved.id)).disposition).toBe("transferred");

    const movedThenCallback = await makeCall(a, { disposition: "transferred" });
    await db.rpc(SERVICE_RPC.callbackRequest, { p_tenant_id: a.tenantId, p_conversation_id: movedThenCallback.conv, p_reason: null, p_best_time: null, p_callback_e164: null });
    await link(a, movedThenCallback.id);
    expect((await callRow(movedThenCallback.id)).disposition).toBe("callback_requested");
  });

  it("never changes a disposition that is already something else, and a second run changes nothing", async () => {
    const booked = await makeCall(a, { disposition: "booked" });
    await db.rpc(SERVICE_RPC.callbackRequest, { p_tenant_id: a.tenantId, p_conversation_id: booked.conv, p_reason: null, p_best_time: null, p_callback_e164: null });
    await link(a, booked.id);
    const first = await callRow(booked.id);
    expect(first.disposition).toBe("booked");
    await link(a, booked.id);
    expect(await callRow(booked.id)).toEqual(first);
  });
});

describe("the inbox worker calls it before link_call_contact", () => {
  it("a delivered call ends up with the language and urgency of its conversation", async () => {
    const conv = conversationId();
    await toolCall(a, conv, { lang: "es" });
    await db.rpc(SERVICE_RPC.urgentIntent, { p_tenant_id: a.tenantId, p_conversation_id: conv, p_reason: "carbon_monoxide" });

    const body = JSON.stringify(endedPayload({ conversationId: conv, agentId: a.providerAgentId, projectId: a.providerProjectId }));
    const res = await ingestPhonicWebhook(body, signedHeaders(body, process.env.PHONIC_WEBHOOK_SECRET!));
    expect(res.status).toBe(200);
    for (let i = 0; i < 10; i += 1) {
      const r = await processInboxBatch({ batch: 50 }, db);
      if (r.claimed === 0) break;
    }

    const { data: call, error } = await db
      .from("calls")
      .select("id, language, urgency")
      .eq("tenant_id", a.tenantId)
      .eq("provider_conversation_id", conv)
      .single();
    expect(error).toBeNull();
    expect(call).toMatchObject({ language: "es", urgency: "urgent" });
    const { data: intents } = await db
      .from("conversation_intents")
      .select("call_id")
      .eq("tenant_id", a.tenantId)
      .eq("provider_conversation_id", conv);
    expect(intents).toEqual([{ call_id: call!.id }]);
  });
});
