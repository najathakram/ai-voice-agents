import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function serviceClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function createTenant(db: SupabaseClient, label: string) {
  const suffix = randomUUID().slice(0, 8);
  const name = label === "alpha" ? `Alpha Builders ${suffix}` : `Bravo Roofing ${suffix}`;
  const { data: t, error } = await db.from("tenants").insert({ slug: `${label}-${suffix}`, name, status: "active", timezone: "America/New_York" }).select("id").single();
  if (error) throw error;
  const providerAgentId = `agent_${suffix}`;
  const providerProjectId = `proj_${suffix}`;
  const { error: aError } = await db.from("agents").insert({ tenant_id: t.id, provider_agent_id: providerAgentId, provider_project_id: providerProjectId, name: `${label}-receptionist`, status: "active" });
  if (aError) throw aError;
  return { tenantId: t.id as string, name, providerAgentId, providerProjectId };
}

export async function createMemberSessionCreds(db: SupabaseClient, tenantId: string, role: "owner" | "manager" | "staff") {
  const email = `e2e-${randomUUID().slice(0, 8)}@synthetic.test`;
  const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const { error: mError } = await db.from("memberships").insert({ tenant_id: tenantId, user_id: data.user.id, role });
  if (mError) throw mError;
  return { email, password, userId: data.user.id };
}

export interface World {
  alpha: { tenantId: string; name: string };
  bravo: { tenantId: string; name: string };
  ownerA: { email: string; password: string };
  ownerB: { email: string; password: string };
  /** One call per Playwright project so parallel projects never share mutable state. */
  aCallIds: Record<"desktop" | "mobile", string>;
  /** Today queue: one mutable call per project (never shared with aCallIds). */
  todayCallIds: Record<"desktop" | "mobile", string>;
  /** Read-only: booked, from +15550100222. */
  bookedCallId: string;
  /** Read-only: caller ID withheld, no number. */
  withheldCallId: string;
}

export function loadWorld(): World {
  return JSON.parse(readFileSync("local-data/e2e-world.json", "utf8")) as World;
}
