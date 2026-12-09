#!/usr/bin/env node
/**
 * LOCAL ONLY: creates one synthetic tenant ("Demo Plumbing (synthetic)") with a mapped agent and
 * an owner + staff user, for manual testing. Random passwords are written to the ignored
 * local-data/dev-users.json and never printed.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

process.loadEnvFile(".env.local");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) {
  console.error("seed-local-users runs only against the local Supabase stack");
  process.exit(1);
}
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const { data: tenant, error } = await db
  .from("tenants")
  .upsert({ slug: "demo-plumbing", name: "Demo Plumbing (synthetic)", status: "active", timezone: "America/Chicago" }, { onConflict: "slug" })
  .select("id")
  .single();
if (error) throw error;
await db.from("agents").upsert(
  { tenant_id: tenant.id, provider_agent_id: "agent_demo_local", provider_project_id: "proj_demo_local", name: "demo-receptionist", status: "active" },
  { onConflict: "provider,provider_agent_id" },
);

const users = {};
for (const role of ["owner", "staff"]) {
  const email = `${role}@demo-plumbing.synthetic.test`;
  const password = `Demo-${randomBytes(12).toString("base64url")}9a`;
  const { data: list } = await db.auth.admin.listUsers();
  const existing = list.users.find((u) => u.email === email);
  const user = existing
    ? (await db.auth.admin.updateUserById(existing.id, { password })).data.user
    : (await db.auth.admin.createUser({ email, password, email_confirm: true })).data.user;
  await db.from("memberships").upsert({ tenant_id: tenant.id, user_id: user.id, role, active: true }, { onConflict: "tenant_id,user_id" });
  users[role] = { email, password };
}
mkdirSync("local-data", { recursive: true });
writeFileSync("local-data/dev-users.json", JSON.stringify({ tenantId: tenant.id, agentId: "agent_demo_local", projectId: "proj_demo_local", users }, null, 2));
console.log("seeded synthetic tenant demo-plumbing; credentials in local-data/dev-users.json");
