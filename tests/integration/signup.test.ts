/**
 * Self sign-up, database half: two tabs at once make one business, and an unpaid self-created business cannot start a
 * phone check even by calling the database function directly (the way PostgREST exposes it). Real Auth users and the
 * real signed-in client; synthetic data; only this file's own rows are asserted on (L-008).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { deleteTenant, serviceClient } from "../support/local-db";

const db = serviceClient();
const userIds: string[] = [];
const tenantIds: string[] = [];

/** A confirmed person with sign-up metadata and no business, signed in (what /welcome sees after the email link). */
async function newcomer(businessName: string) {
  const email = `signup-${randomUUID().slice(0, 8)}@synthetic.test`;
  const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
  const { data, error } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { business_name: businessName, time_zone: "America/Chicago" },
  });
  if (error) throw error;
  userIds.push(data.user.id);
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  return { client, userId: data.user.id };
}

afterAll(async () => {
  for (const id of tenantIds) await deleteTenant(db, id);
  for (const id of userIds) await db.auth.admin.deleteUser(id);
});

describe("signup_create_business", () => {
  it("two concurrent calls (two tabs) make one business", async () => {
    const p = await newcomer("Two Tabs Plumbing (synthetic)");
    const [x, y] = await Promise.all([p.client.rpc("signup_create_business"), p.client.rpc("signup_create_business")]);
    expect(x.error).toBeNull();
    expect(y.error).toBeNull();
    const answers = [x.data, y.data] as { ok: boolean; tenant_id: string; created: boolean }[];
    expect(answers[0].tenant_id).toBe(answers[1].tenant_id);
    expect(answers.filter((a) => a.created).length).toBe(1);
    tenantIds.push(answers[0].tenant_id);
    const { data: rows } = await db.from("tenants").select("id, status, timezone").eq("signed_up_by", p.userId);
    expect(rows).toEqual([{ id: answers[0].tenant_id, status: "onboarding", timezone: "America/Chicago" }]);
    const { data: owners } = await db.from("memberships").select("role").eq("tenant_id", answers[0].tenant_id).eq("user_id", p.userId);
    expect(owners).toEqual([{ role: "owner" }]);
  });

  it("an unpaid self-created owner gets payment_required from member_text_phone_start, and nothing is written", async () => {
    const p = await newcomer("Unpaid Texts Roofing (synthetic)");
    const { data } = await p.client.rpc("signup_create_business");
    const tenantId = (data as { tenant_id: string }).tenant_id;
    tenantIds.push(tenantId);
    const started = await p.client.rpc("member_text_phone_start", { p_tenant_id: tenantId, p_phone_e164: "+15550143001" });
    expect(started.error).toBeNull();
    expect(started.data).toEqual({ error: "payment_required" });
    const { count: deliveries } = await db.from("notification_deliveries").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
    const { count: phones } = await db.from("member_text_phones").select("tenant_id", { count: "exact", head: true }).eq("tenant_id", tenantId);
    expect(deliveries).toBe(0);
    expect(phones).toBe(0);
  });
});
