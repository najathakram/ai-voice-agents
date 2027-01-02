// Makes the people of a closed business anonymous (docs/09-operations.md, "Deleting a closed business", step 8). Run by staff,
// after tenant_empty_service has removed the memberships, with the business id and the user ids of the closing note:
//   node --env-file=<env file> scripts/close-people.mjs <business id> <user id>...          says what it would do
//   node --env-file=<env file> scripts/close-people.mjs --run <business id> <user id>...    does it; it cannot be undone
// The soft delete of Supabase Auth keeps the auth.users row (audit rows point at it) and clears the rest: email and phone become
// a hash, metadata, identities, sessions and factors go. Prints user ids and results only, never an address.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

/** `closed`, `would_close`, or why nothing was done. `not_of_business`: no trace of this person there, so maybe a wrong id. */
export async function closePerson(db, tenantId, userId, run) {
  const memberships = await db.from("memberships").select("tenant_id").eq("user_id", userId).limit(1);
  const admins = await db.from("platform_admins").select("user_id").eq("user_id", userId).limit(1);
  const acted = await db.from("audit_log").select("id").eq("tenant_id", tenantId)
    .or(`actor_user_id.eq.${userId},resource_id.eq.${userId}`).limit(1);
  const signedUp = await db.from("tenants").select("id").eq("id", tenantId).eq("signed_up_by", userId).limit(1);
  // A read that failed is not "no membership" (L-048).
  if ([memberships, admins, acted, signedUp].some((r) => r.error || !r.data)) return "read_failed";
  if (memberships.data.length > 0) return "member";
  if (admins.data.length > 0) return "platform_admin";
  if (acted.data.length + signedUp.data.length === 0) return "not_of_business";
  const user = await db.auth.admin.getUserById(userId);
  if (user.error || !user.data.user) return "not_found";
  if (!run) return "would_close";
  const { error } = await db.auth.admin.deleteUser(userId, true);
  return error ? "auth_failed" : "closed";
}

async function main() {
  const args = process.argv.slice(2);
  const run = args.includes("--run");
  const all = args.filter((a) => a !== "--run");
  const [tenantId, ...ids] = all;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || ids.length === 0 || all.some((id) => !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
    console.error("Usage: node --env-file=<env file> scripts/close-people.mjs [--run] <business id> <user id>... Nothing was changed.");
    process.exitCode = 1;
    return;
  }
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  console.log(`Project: ${new URL(url).hostname}`);
  for (const id of ids) {
    const result = await closePerson(db, tenantId, id, run);
    if (result !== "closed" && result !== "would_close") process.exitCode = 1;
    console.log(`${id} ${result}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
