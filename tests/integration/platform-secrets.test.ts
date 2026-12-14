/**
 * H02 PR-A integration: a platform admin saves provider secrets through `saveSecret` (real aal2 session, real RPC, local
 * Supabase); `getConfig` reads them back; Stripe and Phonic webhooks verify against the STORED secret first (the environment
 * holds a different one). Fake values only; nothing here is live provider evidence.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestStripeWebhook } from "@/modules/billing/ingest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { saveSecret } from "@/modules/platform/secrets";
import { getConfig, invalidateConfig } from "@/server/config";
import { resetServerEnvForTests } from "@/server/env";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";

const db = serviceClient();
const NAMES = ["STRIPE_WEBHOOK_SECRET", "PHONIC_WEBHOOK_SECRET"];
const envStripe = `whsec_${randomBytes(24).toString("base64")}`;
const storedStripe = `whsec_${randomBytes(24).toString("base64")}QZ7K`;
const storedPhonic = `whsec_${randomBytes(32).toString("base64")}`;
const envPhonic = process.env.PHONIC_WEBHOOK_SECRET!;

let admin: AdminPerson;
let adminClient: SupabaseClient;
let tenant: SyntheticTenant;
let memberClient: SupabaseClient;

const nowSec = () => Math.floor(Date.now() / 1000);
function stripeEvent() {
  const eventId = `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const raw = JSON.stringify({ id: eventId, object: "event", api_version: "2026-11-18.endive", created: nowSec(), livemode: false, type: "invoice.paid", data: { object: { id: "in_fake", customer: "cus_fake" } } });
  return { raw, eventId };
}
const stripeHeaders = (raw: string, secret: string) => {
  const t = nowSec();
  return new Headers({ "stripe-signature": `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`, "utf8").digest("hex")}` });
};
const clearRows = () => db.from("platform_secrets").delete().in("name", NAMES);

beforeAll(async () => {
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.STRIPE_WEBHOOK_SECRET = envStripe;
  resetServerEnvForTests();
  await clearRows();
  invalidateConfig();

  admin = await createPlatformAdmin(db);
  adminClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const signed = await adminClient.auth.signInWithPassword({ email: admin.email, password: admin.password });
  if (signed.error) throw signed.error;
  const verified = await adminClient.auth.mfa.challengeAndVerify({ factorId: admin.factorId, code: await nextTotpCode(admin) });
  if (verified.error) throw verified.error;
  tenant = await createTenant(db, "secrets");
  memberClient = (await createMemberSession(db, tenant.tenantId, "owner")).client;
}, 90_000);

afterAll(async () => {
  await clearRows();
  invalidateConfig();
  await deleteTenant(db, tenant.tenantId);
  await db.auth.admin.deleteUser(admin.userId);
});

describe("provider secrets saved by a platform admin", () => {
  it("with nothing stored the environment is what getConfig returns", async () => {
    expect((await getConfig()).STRIPE_WEBHOOK_SECRET).toBe(envStripe);
  });

  it("a business owner cannot save, and nothing is stored", async () => {
    expect(await saveSecret(memberClient, "STRIPE_WEBHOOK_SECRET", storedStripe)).toEqual({ ok: false, reason: "not_found" });
    const { data } = await db.from("platform_secrets").select("name").in("name", NAMES);
    expect(data).toEqual([]);
  });

  it("an admin save is read back by getConfig, and no part of the value is stored or audited in the clear", async () => {
    expect(await saveSecret(adminClient, "STRIPE_WEBHOOK_SECRET", `${storedStripe}\n`)).toEqual({ ok: true, last4: "QZ7K" });
    expect((await getConfig()).STRIPE_WEBHOOK_SECRET).toBe(storedStripe);

    const { data: row } = await db.from("platform_secrets").select("*").eq("name", "STRIPE_WEBHOOK_SECRET").single();
    expect(JSON.stringify(row)).not.toContain(storedStripe.slice(6));
    expect(row?.last4).toBe("QZ7K");
    expect(row?.updated_by).toBe(admin.userId);

    const { data: audit } = await db.from("audit_log").select("action, metadata").like("action", "platform.secret%").eq("actor_user_id", admin.userId);
    expect(audit?.length).toBeGreaterThan(0);
    expect(audit?.find((a) => a.action === "platform.secret_set")?.metadata).toEqual({ name: "STRIPE_WEBHOOK_SECRET" });
    expect(JSON.stringify(audit)).not.toContain(storedStripe.slice(6));
    expect(JSON.stringify(audit)).not.toContain("QZ7K");
  });

  it("a Stripe webhook signed with the stored secret is accepted and queued; one signed with the environment's is refused", async () => {
    const good = stripeEvent();
    const res = await ingestStripeWebhook(good.raw, stripeHeaders(good.raw, storedStripe));
    expect(res.status).toBe(200);
    const { data } = await db.from("webhook_inbox").select("state").eq("provider", "stripe").eq("dedupe_key", good.eventId);
    expect(data).toHaveLength(1);

    const stale = stripeEvent();
    expect((await ingestStripeWebhook(stale.raw, stripeHeaders(stale.raw, envStripe))).status).toBe(401);
    const { data: none } = await db.from("webhook_inbox").select("id").eq("provider", "stripe").eq("dedupe_key", stale.eventId);
    expect(none).toHaveLength(0);
  });

  it("a Phonic webhook signed with the stored secret is accepted and queued; one signed with the environment's is refused", async () => {
    expect(await saveSecret(adminClient, "PHONIC_WEBHOOK_SECRET", storedPhonic)).toMatchObject({ ok: true });
    const conv = conversationId();
    const body = JSON.stringify(endedPayload({ conversationId: conv, agentId: tenant.providerAgentId, projectId: tenant.providerProjectId }));
    expect(await ingestPhonicWebhook(body, signedHeaders(body, storedPhonic))).toEqual({ status: 200, body: { received: true, duplicate: false } });
    const { data } = await db.from("webhook_inbox").select("state").eq("dedupe_key", `conversation.ended:${conv}`);
    expect(data).toHaveLength(1);

    const other = conversationId();
    const body2 = JSON.stringify(endedPayload({ conversationId: other, agentId: tenant.providerAgentId, projectId: tenant.providerProjectId }));
    expect((await ingestPhonicWebhook(body2, signedHeaders(body2, envPhonic))).status).toBe(401);
  });

  it("with the rows deleted, the next read after invalidation is the environment again", async () => {
    await clearRows();
    invalidateConfig();
    expect((await getConfig()).STRIPE_WEBHOOK_SECRET).toBe(envStripe);
    expect((await getConfig()).PHONIC_WEBHOOK_SECRET).toBe(envPhonic);
  });
});
