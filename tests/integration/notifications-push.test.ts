/**
 * P61 web push, against the LOCAL Supabase stack with a FAKE push service (nothing leaves the machine): the worker
 * claims the push channel, sends, finishes the row, drops dead endpoints, and an old build never claims a push row.
 */
import { createECDH } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliverNotificationsBatch } from "@/modules/notifications/deliver";
import { listCouldNotDeliver } from "@/modules/notifications/queries";
import { defaultSendDeps } from "@/modules/texts/send";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";
import { FakeEmail } from "../support/fake-email";
import { FakePush } from "../support/fake-push";
import { FakeSms } from "../support/fake-sms";

const db = serviceClient();
let t: SyntheticTenant;
let owner: Awaited<ReturnType<typeof createMemberSession>>;
let n = 0;
const EP = (name: string) => `https://fcm.googleapis.com/fcm/send/synthetic-${name}-${process.pid}`;

const ecdh = createECDH("prime256v1");
ecdh.generateKeys();
const vapid = { publicKey: ecdh.getPublicKey().toString("base64url"), privateKey: ecdh.getPrivateKey().toString("base64url"), subject: "https://app.example.test" };

const deps = (push: FakePush | null) => ({
  email: new FakeEmail(),
  push: { vapid: push ? vapid : null, send: (push ?? new FakePush()).send },
  appBaseUrl: "https://app.example.test",
  send: { ...defaultSendDeps(db, new FakeSms()), appBaseUrl: "https://app.example.test" },
});
const subscribe = (endpoint: string) => owner.client.rpc("push_subscription_set", { p_endpoint: endpoint, p_p256dh: "AAAA", p_auth: "BBBB" });
const urgent = async (phone = "+15550187005") => {
  n += 1;
  const r = await db.rpc("notify_urgent_call_service", { p_tenant_id: t.tenantId, p_provider_conversation_id: `conv-push-${process.pid}-${n}`, p_call_id: null, p_reason: "gas_smell", p_callback_e164: phone });
  expect(r.data).toMatchObject({ created: true });
};
const pushRows = async () => (await db.from("notification_deliveries").select("id, status, skip_reason, last_error_code").eq("tenant_id", t.tenantId).eq("channel", "push").order("created_at")).data!;
const clear = async () => {
  await db.from("notification_deliveries").delete().eq("tenant_id", t.tenantId);
  await db.from("push_subscriptions").delete().eq("tenant_id", t.tenantId);
};

beforeAll(async () => {
  t = await createTenant(db, "push-deliver");
  owner = await createMemberSession(db, t.tenantId, "owner");
});
afterAll(async () => {
  await deleteTenant(db, t.tenantId);
});

describe("push deliveries", () => {
  it("an old build's claim (p_limit only) sends the email and leaves the push row waiting", async () => {
    await clear();
    expect((await subscribe(EP("old"))).data).toMatchObject({ ok: true });
    await urgent();
    // What a build from before P61 sends: no channel list.
    // At most 100 rows per claim across every business, oldest first: claim until ours comes back.
    let mine: { tenant_id: string; channel: string }[] = [];
    for (let i = 0; i < 30 && mine.length === 0; i += 1) {
      const claimed = await db.rpc("notification_deliveries_claim_service", { p_limit: 100 });
      expect(claimed.error).toBeNull();
      const rows = claimed.data as { tenant_id: string; channel: string }[];
      mine = rows.filter((d) => d.tenant_id === t.tenantId);
      if (rows.length === 0) break;
    }
    expect(mine.map((d) => d.channel)).toEqual(["email"]);
    expect(await pushRows()).toMatchObject([{ status: "waiting" }]);
  });

  it("a push row reaches the fake push service and finishes sent, with the alert line and no caller data", async () => {
    await clear();
    await subscribe(EP("a"));
    await urgent();
    const push = new FakePush();
    const out = await deliverNotificationsBatch({ limit: 100 }, db, deps(push));
    expect(out.push).toBeGreaterThan(0);
    expect(await pushRows()).toMatchObject([{ status: "sent", last_error_code: null }]);
    expect(push.sent).toHaveLength(1);
    const body = JSON.parse(push.sent[0]!.body);
    expect(body).toMatchObject({ title: "Urgent call", body: expect.stringContaining("push-deliver") });
    expect(body.url).toMatch(/^https:\/\/app\.example\.test\//);
    expect(push.sent[0]!.body).not.toContain("0187005");
    expect(push.sent[0]).toMatchObject({ ttl: 3600, urgency: "high" });
  });

  it("with a malformed key the email is sent and the push row waits as not_set_up, attempt given back", async () => {
    await clear();
    await subscribe(EP("b"));
    await urgent();
    const push = new FakePush();
    await deliverNotificationsBatch({ limit: 100 }, db, deps(null));
    expect(await pushRows()).toMatchObject([{ status: "waiting", skip_reason: "not_set_up" }]);
    expect(push.sent).toHaveLength(0);
    const email = (await db.from("notification_deliveries").select("status").eq("tenant_id", t.tenantId).eq("channel", "email").single()).data;
    expect(email).toMatchObject({ status: "sent" });
  });

  it("a 410 deletes the subscription and the delivery is skipped no_device; a 429 keeps it and retries", async () => {
    await clear();
    await subscribe(EP("gone"));
    await urgent();
    const push = new FakePush();
    push.faults.set(EP("gone"), 410);
    await deliverNotificationsBatch({ limit: 100 }, db, deps(push));
    expect(await pushRows()).toMatchObject([{ status: "skipped", skip_reason: "no_device" }]);
    expect((await db.from("push_subscriptions").select("endpoint").eq("tenant_id", t.tenantId)).data).toEqual([]);

    await clear();
    await subscribe(EP("busy"));
    await urgent();
    const busy = new FakePush();
    busy.faults.set(EP("busy"), 429);
    await deliverNotificationsBatch({ limit: 100 }, db, deps(busy));
    expect(await pushRows()).toMatchObject([{ status: "waiting", last_error_code: "push_429" }]);
    expect((await db.from("push_subscriptions").select("endpoint").eq("tenant_id", t.tenantId)).data).toHaveLength(1);
  });

  it("a device that turned on 'show who called' gets the caller; the switch is per device and off by default", async () => {
    await clear();
    await subscribe(EP("off"));
    await subscribe(EP("on"));
    expect((await owner.client.rpc("push_subscription_detail_set", { p_endpoint: EP("on"), p_show: true })).data).toMatchObject({ ok: true });
    await urgent("+15550187006");
    const push = new FakePush();
    await deliverNotificationsBatch({ limit: 100 }, db, deps(push));
    expect(push.sent).toHaveLength(2);
    expect(push.sent.find((s) => s.endpoint === EP("off"))!.body).not.toContain("0187006");
    expect(JSON.parse(push.sent.find((s) => s.endpoint === EP("on"))!.body).body).toMatch(/\n\(555\) 018-7006$/); // the number only, never why
  });

  it("Could not deliver never lists a push row, even a failed one", async () => {
    await clear();
    await subscribe(EP("c"));
    await urgent();
    const row = (await pushRows())[0]!;
    ownerSql(`update public.notification_deliveries set status = 'failed', last_error_code = 'push_403' where id = '${row.id}'`);
    const trouble = await listCouldNotDeliver(owner.client, t.tenantId, owner.userId);
    expect(trouble.filter((r) => (r.channel as string) === "push")).toEqual([]);
  });
});
