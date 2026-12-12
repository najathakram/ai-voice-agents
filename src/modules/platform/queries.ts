import "server-only";
import { createClient } from "@/lib/supabase/server";
import { parseTenant, parseTenantList, type PlatformTenant } from "./model";

/** Every business, counts only. Each call is recorded by the database. Null when it cannot be read (including a session below aal2). */
export async function loadTenants(): Promise<PlatformTenant[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_tenants_list");
  if (error) return null;
  return parseTenantList(data);
}

/** One business. Opening it is recorded against that business. Null for an unknown id and for anyone who is not an active admin. */
export async function loadTenant(id: string): Promise<PlatformTenant | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_tenant_get", { p_tenant_id: id });
  if (error) return null;
  return parseTenant(data);
}
