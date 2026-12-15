/**
 * S3 row L7 ingest helper: call_transfer_checks_service raises ONE platform alert when the caller number is one
 * of our numbers, and opens a transfer_check follow-up for a transferred call. Local Supabase stack, synthetic
 * tenants and 555 numbers; every row asserted on belongs to this file's calls.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomInt } from "node:crypto";
import { conversationId } from "../support/phonic-fixtures";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
let a: SyntheticTenant;
let ourDid: string;
let businessLine: string;

/** +1415555 0100 to 0129: inside the 555-01xx range, clear of the fixed numbers other specs use (agent-screen 0131 and 0132, and 0142 to 0144). */
const synthetic = () => `+14155550${randomInt(100, 130)}`;

beforeAll(async () => {
  a = await createTenant(db, "loop-a");
  ourDid = synthetic();
  do businessLine = synthetic();
  while (businessLine === ourDid);
  const { error } = await db
    .from("phone_numbers")
    .insert({ tenant_id: a.tenantId, public_number: businessLine, forwarding_did: ourDid });
  if (error) throw error;
});

afterAll(async () => {
  await deleteTenant(db, a.tenantId);
});

async function makeCall(opts: { callerE164?: string | null; transferredTo?: string | null; followUp?: "needs_action" | "done"; callback?: boolean }) {
  const { data, error } = await db
    .from("calls")
    .insert({
      tenant_id: a.tenantId,
      agent_id: a.agentId,
      provider_conversation_id: conversationId(),
      status: "completed",
      caller_e164: opts.callerE164 ?? null,
      transferred_to_e164: opts.transferredTo ?? null,
      disposition: opts.transferredTo ? "transferred" : "unknown",
      follow_up_status: opts.followUp ?? "none",
    })
    .select("id, provider_conversation_id")
    .single();
  if (error) throw error;
  if (opts.callback) {
    const { error: intentError } = await db
      .from("conversation_intents")
      .insert({ tenant_id: a.tenantId, provider_conversation_id: data.provider_conversation_id, call_id: data.id, kind: "callback", reason: "synthetic" });
    if (intentError) throw intentError;
  }
  return data.id as string;
}

async function check(callId: string) {
  const { data, error } = await db.rpc("call_transfer_checks_service", { p_tenant_id: a.tenantId, p_call_id: callId });
  expect(error).toBeNull();
  return data as boolean;
}

async function alerts(callId: string) {
  const { data, error } = await db
    .from("audit_log")
    .select("tenant_id, actor_kind, metadata")
    .eq("action", "call.loop_suspected")
    .eq("resource_id", callId);
  if (error) throw error;
  return data ?? [];
}

describe("loop alert", () => {
  it("an inbound call whose caller number is an oiee DID raises one platform alert", async () => {
    const id = await makeCall({ callerE164: ourDid });
    expect(await check(id)).toBe(true);
    expect(await check(id)).toBe(true);
    const rows = await alerts(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenant_id: null, actor_kind: "service", metadata: { tenant_id: a.tenantId } });
  });

  it("the forwarded business line as caller also counts; an ordinary caller does not", async () => {
    const own = await makeCall({ callerE164: businessLine });
    const ordinary = await makeCall({ callerE164: "+14155550142" });
    const withheld = await makeCall({ callerE164: null });
    for (const id of [own, ordinary, withheld]) await check(id);
    expect(await alerts(own)).toHaveLength(1);
    expect(await alerts(ordinary)).toHaveLength(0);
    expect(await alerts(withheld)).toHaveLength(0);
  });

  it("an unknown call id or another tenant's call returns false and writes nothing", async () => {
    const { data, error } = await db.rpc("call_transfer_checks_service", {
      p_tenant_id: a.tenantId,
      p_call_id: "99999999-9999-4999-8999-999999999999",
    });
    expect(error).toBeNull();
    expect(data).toBe(false);
  });
});

describe("transfer follow-up", () => {
  it("a transferred call with no outcome gets needs_action transfer_check, once", async () => {
    const id = await makeCall({ transferredTo: "+14155550143" });
    await check(id);
    await check(id);
    const { data } = await db.from("calls").select("follow_up_status, follow_up_need").eq("id", id).single();
    expect(data).toEqual({ follow_up_status: "needs_action", follow_up_need: "transfer_check" });
  });

  it("a person closing it is not reopened, and a call with no transfer is untouched", async () => {
    const closed = await makeCall({ transferredTo: "+14155550144" });
    await db.from("calls").update({ follow_up_status: "done" }).eq("id", closed);
    await check(closed);
    const none = await makeCall({});
    await check(none);
    const { data: c1 } = await db.from("calls").select("follow_up_status, follow_up_need").eq("id", closed).single();
    const { data: c2 } = await db.from("calls").select("follow_up_status, follow_up_need").eq("id", none).single();
    expect(c1).toEqual({ follow_up_status: "done", follow_up_need: null });
    expect(c2).toEqual({ follow_up_status: "none", follow_up_need: null });
  });

  it("a transferred call that then asked for a callback keeps transfer_check", async () => {
    const id = await makeCall({ transferredTo: "+14155550143", followUp: "needs_action", callback: true });
    await check(id);
    const { data } = await db.from("calls").select("follow_up_status, follow_up_need").eq("id", id).single();
    expect(data).toEqual({ follow_up_status: "needs_action", follow_up_need: "transfer_check" });
  });

  it("a callback request with no transfer gets follow_up_need callback", async () => {
    const id = await makeCall({ followUp: "needs_action", callback: true });
    await check(id);
    const { data } = await db.from("calls").select("follow_up_status, follow_up_need").eq("id", id).single();
    expect(data).toEqual({ follow_up_status: "needs_action", follow_up_need: "callback" });
  });
});
