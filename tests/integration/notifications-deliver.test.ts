/**
 * S4 owner alerts by email, against the LOCAL Supabase stack with a FAKE email provider (nothing leaves the machine).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliverNotificationsBatch } from "@/modules/notifications/deliver";
import { defaultSendDeps } from "@/modules/texts/send";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";
import { FakeEmail } from "../support/fake-email";
import { FakePush } from "../support/fake-push";
import { FakeSms } from "../support/fake-sms";

const db = serviceClient();
let t: SyntheticTenant;
let owner: Awaited<ReturnType<typeof createMemberSession>>;
let ownerEmail: string;

const deps = (email: FakeEmail) => ({ email, push: { vapid: null, send: new FakePush().send }, appBaseUrl: "https://app.example.test", send: { ...defaultSendDeps(db, new FakeSms()), appBaseUrl: "https://app.example.test" } });
const rowOf = async () => (await db.from("notification_deliveries").select("id, status, skip_reason, attempts").eq("tenant_id", t.tenantId).eq("channel", "email").single()).data!;
const due = (id: string) => ownerSql(`update public.notification_deliveries set next_attempt_at = now() - interval '1 minute' where id = '${id}'`);

beforeAll(async () => {
  t = await createTenant(db, "email-deliver");
  owner = await createMemberSession(db, t.tenantId, "owner");
  ownerEmail = (await db.auth.admin.getUserById(owner.userId)).data.user!.email!;
  // Email on, text off: one email delivery for the alert.
  await owner.client.rpc("notification_pref_set", { p_tenant_id: t.tenantId, p_kind: "urgent_call", p_email: true, p_sms: false });
  const raised = await db.rpc("notify_urgent_call_service", {
    p_tenant_id: t.tenantId, p_provider_conversation_id: "conv-email-1", p_call_id: null, p_reason: "caller_emergency", p_callback_e164: "+15550187004",
  });
  expect(raised.data).toMatchObject({ created: true });
});

afterAll(async () => {
  await deleteTenant(db, t.tenantId);
});

describe("email deliveries", () => {
  it("no key leaves waiting email_not_set_up", async () => {
    const email = new FakeEmail();
    email.hasKey = false;
    await deliverNotificationsBatch({ limit: 100 }, db, deps(email));
    const row = await rowOf();
    expect(row).toMatchObject({ status: "waiting", skip_reason: "email_not_set_up" });
    expect(email.delivered).toHaveLength(0);
  });

  it("email sent once under a retried worker run", async () => {
    const email = new FakeEmail();
    due((await rowOf()).id as string);
    await deliverNotificationsBatch({ limit: 100 }, db, deps(email));
    expect((await rowOf()).status).toBe("sent");
    expect(email.delivered.filter((m) => m.to === ownerEmail)).toHaveLength(1);
    const sent = email.delivered.find((m) => m.to === ownerEmail)!;
    expect(sent.idempotencyKey).toBe((await rowOf()).id);
    expect(sent.text).toContain("(555) 018-7004");

    // The report of the first run was lost and a person (or a bug) puts the row back: the provider key is the delivery
    // id, so the second run cannot send a second email.
    const id = (await rowOf()).id as string;
    ownerSql(`update public.notification_deliveries set status = 'waiting', next_attempt_at = now() - interval '1 minute' where id = '${id}'`);
    await deliverNotificationsBatch({ limit: 100 }, db, deps(email));
    expect(email.delivered.filter((m) => m.to === ownerEmail)).toHaveLength(1);
    expect(email.calls.filter((m) => m.to === ownerEmail).every((m) => m.idempotencyKey === id)).toBe(true);
  });
});
