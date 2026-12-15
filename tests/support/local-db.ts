import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function serviceClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export interface SyntheticTenant {
  tenantId: string;
  agentId: string;
  providerAgentId: string;
  providerProjectId: string;
}

/** Creates a synthetic tenant + mapped agent with unique ids, so tests never collide. */
export async function createTenant(db: SupabaseClient, label: string): Promise<SyntheticTenant> {
  const suffix = randomUUID().slice(0, 8);
  const { data: tenant, error } = await db
    .from("tenants")
    .insert({ slug: `${label}-${suffix}`, name: `${label} ${suffix} (synthetic)`, status: "active" })
    .select("id")
    .single();
  if (error) throw error;
  const providerAgentId = `agent_${suffix}`;
  const providerProjectId = `proj_${suffix}`;
  const { data: agent, error: agentError } = await db
    .from("agents")
    .insert({ tenant_id: tenant.id, provider_agent_id: providerAgentId, provider_project_id: providerProjectId, name: `${label}-receptionist`, status: "active" })
    .select("id")
    .single();
  if (agentError) throw agentError;
  return { tenantId: tenant.id, agentId: agent.id, providerAgentId, providerProjectId };
}

/** Creates a confirmed synthetic user with a random password and signs them in. */
export async function createMemberSession(db: SupabaseClient, tenantId: string, role: "owner" | "manager" | "staff") {
  const email = `user-${randomUUID().slice(0, 8)}@synthetic.test`;
  const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const { error: mError } = await db.from("memberships").insert({ tenant_id: tenantId, user_id: data.user.id, role });
  if (mError) throw mError;
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  return { client, userId: data.user.id };
}

export async function deleteTenant(db: SupabaseClient, tenantId: string) {
  // Queued jobs name their business only in the payload (nothing cascades), and a business that keeps its audit rows is not
  // deleted at all: its jobs would stay in the shared queue and crowd out the tests that claim jobs one at a time.
  await db.from("webhook_inbox").delete().eq("payload->>tenant_id", tenantId);
  await db.from("tenants").delete().eq("id", tenantId);
}
