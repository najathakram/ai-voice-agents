import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publicEnv } from "@/lib/env.public";
import { serverEnv } from "@/server/env";

/**
 * Service-role client. BYPASSES RLS. Use only from server-side code paths that
 * have already resolved the tenant from a trusted source (verified provider
 * mapping or checked membership), and always filter by that tenant_id.
 * Never return it, or rows it reads without tenant filtering, to a browser.
 */
export function createServiceClient(): SupabaseClient {
  return createClient(
    publicEnv().NEXT_PUBLIC_SUPABASE_URL,
    serverEnv().SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}
