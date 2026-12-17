/**
 * S4 owner alerts, against the LOCAL Supabase stack with FAKE sms and email providers (nothing leaves the machine).
 * An urgent text that does not reach the owner must reach them by email even when their email switch for it is off.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliverNotificationsBatch } from "@/modules/notifications/deliver";
import { defaultSendDeps } from "@/modules/texts/send";
import { recordTextStatus } from "@/modules/texts/status";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";
import { FakeEmail } from "../support/fake-email";
import { FakePush } from "../support/fake-push";
import { FakeSms } from "../support/fake-sms";

const db = serviceClient();
const OWNER_PHONE = `+1555019${String(Math.floor(Math.random() * 9000) + 1000)}`;
let t: SyntheticTenant;
let owner: Awaited<ReturnType<typeof createMemberSession>>;
let ownerEmail: string;
let previousPlatform: string;
let platformSid: string;

beforeAll(async () => {
  t = await createTenant(db, "urgent-fallback");
  owner = await createMemberSession(db, t.tenantId, "owner");
  ownerEmail = (await db.auth.admin.getUserById(owner.userId)).data.user!.email!;
  previousPlatform = ownerSql("select coalesce(messaging_service_sid, '') || '|' || state || '|' || spanish_keywords_set from public.text_senders where scope = 'platform'");
  ownerSql(
    "update public.text_senders set messaging_service_sid = coalesce(messaging_service_sid, 'MGplatformfallback01'), state = 'ready', spanish_keywords_set = true where scope = 'platform'",
  );
  platformSid = ownerSql("select messaging_service_sid from public.text_senders where scope = 'platform'");
  // The owner's phone is verified and has consented on the platform scope.
  ownerSql(`insert into public.member_text_phones (tenant_id, user_id, phone_e164, state, verified_at) values ('${t.tenantId}', '${owner.userId}', '${OWNER_PHONE}', 'verified', now())`);
  ownerSql(
    `insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, user_id, language, script_version) values (null, '${OWNER_PHONE}', 'platform', true, 'settings', '${owner.userId}', 'en', 'settings-v1')`,
  );
});

afterAll(async () => {
  const [sid, state, spanish] = previousPlatform.split("|");
  ownerSql(`update public.text_senders set state = '${state}', spanish_keywords_set = ${spanish}, messaging_service_sid = ${sid ? `'${sid}'` : "null"} where scope = 'platform'`);
  // text_consents is append-only by design: the synthetic platform consent row of this local run stays.
  await deleteTenant(db, t.tenantId);
});

describe("urgent text that does not arrive", () => {
  it("undelivered urgent sms falls back to email when email is off", async () => {
    // Email off, text on, for the urgent call kind.
    const pref = await owner.client.rpc("notification_pref_set", { p_tenant_id: t.tenantId, p_kind: "urgent_call", p_email: false, p_sms: true });
    expect(pref.data).toMatchObject({ ok: true });
    const raised = await db.rpc("notify_urgent_call_service", {
      p_tenant_id: t.tenantId, p_provider_conversation_id: "conv-fallback-1", p_call_id: null, p_reason: "gas_smell", p_callback_e164: "+15550187003",
    });
    expect(raised.data).toMatchObject({ created: true });

    const sms = new FakeSms();
    const email = new FakeEmail();
    const deps = { email, push: { vapid: null, send: new FakePush().send }, appBaseUrl: "https://app.example.test", send: { ...defaultSendDeps(db, sms), appBaseUrl: "https://app.example.test" } };
    const first = await deliverNotificationsBatch({ limit: 100 }, db, deps);
    expect(first.texts).toBeGreaterThanOrEqual(1);
    const mineSms = sms.accepted.filter((m) => m.to === OWNER_PHONE);
    expect(mineSms).toHaveLength(1);
    expect(mineSms[0]!.body).toContain("gas smell reported");
    expect(email.delivered.filter((m) => m.to === ownerEmail)).toHaveLength(0);

    // Twilio later says it was not delivered.
    const delivery = await db.from("notification_deliveries").select("id, provider_message_id").eq("tenant_id", t.tenantId).eq("channel", "sms").single();
    expect(delivery.data?.provider_message_id).toBeTruthy();
    const recorded = await recordTextStatus(db, { table: "d", id: delivery.data!.id as string, status: "undelivered", providerSid: delivery.data!.provider_message_id as string, errorCode: 30007, messagingServiceSid: platformSid });
    expect(recorded.result).toBe("applied");

    // The fallback email exists for the same alert, although the person turned email off for this kind.
    const emails = await db.from("notification_deliveries").select("id, status").eq("tenant_id", t.tenantId).eq("channel", "email");
    expect(emails.data).toHaveLength(1);
    await deliverNotificationsBatch({ limit: 100 }, db, deps);
    expect(email.delivered.filter((m) => m.to === ownerEmail)).toHaveLength(1);
  });
});
