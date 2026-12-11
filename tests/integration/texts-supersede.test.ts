/**
 * S4 texts, against the LOCAL Supabase stack with a FAKE sms provider (nothing leaves the machine; 555-01xx numbers).
 * A visit that is booked, moved and then cancelled leaves one text that may go out: the cancel. The earlier rows are
 * superseded when the later one is queued, so even a worker that runs in quiet hours and again in the morning sends once.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processCallerTexts, defaultSendDeps } from "@/modules/texts/send";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";
import { FakeSms } from "../support/fake-sms";

const db = serviceClient();
const CALLER = "+15550187001";
let t: SyntheticTenant;

function day(offset: number, hourUtc: number, minute = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  d.setUTCHours(hourUtc, minute, 0, 0);
  return d.toISOString();
}

function visitUpdate(id: string, set: string) {
  ownerSql(`select private.appointment_write_on(); update public.appointments set ${set} where id = '${id}'; select private.appointment_write_off();`);
}

beforeAll(async () => {
  t = await createTenant(db, "texts-supersede");
  await db.from("tenants").update({ timezone: "America/New_York", name: "Supersede Plumbing (synthetic)" }).eq("id", t.tenantId);
});

afterAll(async () => {
  await deleteTenant(db, t.tenantId);
});

describe("caller texts for one visit", () => {
  it("move then cancel inside quiet hours sends only the cancel", async () => {
    const conversation = `conv-${randomUUID().slice(0, 8)}`;
    const staffId = randomUUID();
    const typeId = randomUUID();
    const callId = randomUUID();
    const apptId = randomUUID();
    expect((await db.from("staff").insert({ id: staffId, tenant_id: t.tenantId, name: "Sam Synthetic" })).error).toBeNull();
    expect((await db.from("appointment_types").insert({ id: typeId, tenant_id: t.tenantId, name: "Visit", duration_minutes: 60 })).error).toBeNull();
    expect((await db.from("calls").insert({ id: callId, tenant_id: t.tenantId, provider_conversation_id: conversation, status: "completed", caller_e164: CALLER, dialed_e164: "+15550180100" })).error).toBeNull();

    // A ready business sender with the Spanish stop words set, and the caller's consent on THIS call.
    ownerSql(
      `insert into public.text_senders (scope, tenant_id, messaging_service_sid, phone_e164, state, spanish_keywords_set) values ('tenant', '${t.tenantId}', 'MGsupersede${conversation.slice(-8)}', '+15550180199', 'ready', true)`,
    );
    const consent = await db.rpc("text_consent_record_service", {
      p_tenant_id: t.tenantId,
      p_provider_conversation_id: conversation,
      p_phone_e164: CALLER,
      p_granted: true,
      p_language: "en",
      p_script_version: "consent-v1",
    });
    expect(consent.error).toBeNull();

    const start = day(5, 15);
    const end = day(5, 16);
    expect(
      (
        await db.from("appointments").insert({
          id: apptId, tenant_id: t.tenantId, staff_id: staffId, appointment_type_id: typeId, starts_at: start, ends_at: end,
          block_start: start, block_end: end, status: "held", hold_expires_at: new Date(Date.now() + 3600_000).toISOString(),
          created_by_kind: "receptionist", source_call_id: callId,
        })
      ).error,
    ).toBeNull();

    visitUpdate(apptId, "status = 'confirmed', hold_expires_at = null");
    const moved = day(6, 15);
    visitUpdate(apptId, `starts_at = '${moved}', ends_at = '${day(6, 16)}', block_start = '${moved}', block_end = '${day(6, 16)}'`);
    visitUpdate(apptId, "status = 'cancelled', hold_expires_at = null");

    const rows = await db.from("caller_texts").select("kind, status, skip_reason").eq("appointment_id", apptId).order("seq");
    expect(rows.data?.map((r) => `${r.kind}:${r.status}`)).toEqual(["caller_confirmation:skipped", "caller_moved:skipped", "caller_cancelled:waiting"]);

    const sms = new FakeSms();
    const at = (iso: string) => ({ ...defaultSendDeps(db, sms), now: () => new Date(iso), appBaseUrl: "https://app.example.test" });

    // 03:00 New York the day before the cancelled start: held, nothing sent.
    const night = await processCallerTexts({ limit: 100 }, db, at(day(4, 8)));
    expect(night.held).toBeGreaterThanOrEqual(1);
    expect(sms.accepted).toHaveLength(0);

    // The hold is over (the clock in the database is the real one): 08:30 New York, the cancel goes, once.
    ownerSql(`update public.caller_texts set held_until = now() - interval '1 minute' where appointment_id = '${apptId}' and status = 'held'`);
    await processCallerTexts({ limit: 100 }, db, at(day(4, 13, 30)));
    const mine = sms.accepted.filter((m) => m.to === CALLER);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.body).toContain("is cancelled");
    expect(mine[0]!.body).toContain("Supersede Plumbing (synthetic)");
    expect(mine[0]!.statusCallback).toMatch(/\?d=c[0-9a-f-]{36}&m=MGsupersede/);
    const final = await db.from("caller_texts").select("kind, status").eq("appointment_id", apptId).order("seq");
    expect(final.data?.map((r) => `${r.kind}:${r.status}`)).toEqual(["caller_confirmation:skipped", "caller_moved:skipped", "caller_cancelled:sent"]);
  });
});
