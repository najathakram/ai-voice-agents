/**
 * Self sign-up, database half: two tabs at once make one business, and an unpaid self-created business cannot start a
 * phone check even by calling the database function directly (the way PostgREST exposes it). Real Auth users and the
 * real signed-in client; synthetic data; only this file's own rows are asserted on (L-008).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { serviceClient } from "../support/local-db";
import { MAILPIT, waitForMail } from "../support/team";

const db = serviceClient();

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
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  return { client, userId: data.user.id };
}

// No clean-up: a business with its `tenant.self_created` audit row cannot be deleted (audit_log is append-only) and its
// owner is an audit actor. Names are unique per run and every assertion uses this file's own ids (L-008, as team.test.ts).

describe("signup_create_business", () => {
  it("two concurrent calls (two tabs) make one business", async () => {
    const p = await newcomer("Two Tabs Plumbing (synthetic)");
    const [x, y] = await Promise.all([p.client.rpc("signup_create_business"), p.client.rpc("signup_create_business")]);
    expect(x.error).toBeNull();
    expect(y.error).toBeNull();
    type Answer = { ok: boolean; tenant_id: string; created: boolean };
    const [first, second] = [x.data as Answer, y.data as Answer];
    expect(first.tenant_id).toBe(second.tenant_id);
    expect([first, second].filter((a) => a.created).length).toBe(1);
    const { data: rows } = await db.from("tenants").select("id, status, timezone").eq("signed_up_by", p.userId);
    expect(rows).toEqual([{ id: first.tenant_id, status: "onboarding", timezone: "America/Chicago" }]);
    const { data: owners } = await db.from("memberships").select("role").eq("tenant_id", first.tenant_id).eq("user_id", p.userId);
    expect(owners).toEqual([{ role: "owner" }]);
  });

  it("an unpaid self-created owner gets payment_required from member_text_phone_start, and nothing is written", async () => {
    const p = await newcomer("Unpaid Texts Roofing (synthetic)");
    const { data } = await p.client.rpc("signup_create_business");
    const tenantId = (data as { tenant_id: string }).tenant_id;
    const started = await p.client.rpc("member_text_phone_start", { p_tenant_id: tenantId, p_phone_e164: "+15550143001" });
    expect(started.error).toBeNull();
    expect(started.data).toEqual({ error: "payment_required" });
    const { count: deliveries } = await db.from("notification_deliveries").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
    const { count: phones } = await db.from("member_text_phones").select("tenant_id", { count: "exact", head: true }).eq("tenant_id", tenantId);
    expect(deliveries).toBe(0);
    expect(phones).toBe(0);
  });
});

describe("sign-up through the real path", () => {
  it("sign up, follow the token_hash link from the caught email, call the function, and see only the new business", async () => {
    const email = `signup-${randomUUID().slice(0, 8)}@synthetic.test`;
    const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const up = await client.auth.signUp({ email, password, options: { data: { business_name: "Real Path Roofing (synthetic)", time_zone: "America/Denver" } } });
    expect(up.error).toBeNull();
    // Confirmations are on: no session until the link is followed.
    expect(up.data.session).toBeNull();

    const mail = await waitForMail(email);
    const message = (await (await fetch(`${MAILPIT}/api/v1/message/${mail.id}`)).json()) as { HTML: string };
    const link = /href="([^"]*\/auth\/confirm\?[^"]*)"/.exec(message.HTML)?.[1]?.replaceAll("&amp;", "&");
    expect(link).toBeTruthy();
    const url = new URL(link!);
    expect(url.pathname).toBe("/auth/confirm");
    expect(url.searchParams.get("type")).toBe("email");
    expect(url.searchParams.get("next")).toBe("/welcome");
    const tokenHash = url.searchParams.get("token_hash");
    expect(tokenHash).toBeTruthy();

    // What /auth/confirm does with the link, here with a client that has never seen this person (a fresh device).
    const verified = await client.auth.verifyOtp({ token_hash: tokenHash!, type: "email" });
    expect(verified.error).toBeNull();

    const made = await client.rpc("signup_create_business");
    expect(made.error).toBeNull();
    const answer = made.data as { ok: boolean; tenant_id: string; created: boolean };
    expect(answer).toMatchObject({ ok: true, created: true });

    const { data: visible } = await client.from("tenants").select("id");
    expect(visible).toEqual([{ id: answer.tenant_id }]);
  });
});
