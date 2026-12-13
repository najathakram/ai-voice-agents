import "server-only";
import { createClient } from "@/lib/supabase/server";
import { getStripeBilling } from "@/integrations/stripe/client";
import { serverEnv } from "@/server/env";
import { billingHealthLines, parseBillingHealth } from "./billing-health";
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

/**
 * What to say about billing alerts and the two billing jobs' last runs. Each call is recorded by the database. Null when it cannot be read.
 * The alert address, email key, sender address and Stripe are only checked for being set here on the server; the address itself never leaves it.
 */
export async function loadBillingLines(): Promise<{ quiet: boolean; lines: string[] } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_billing_health");
  const health = error ? null : parseBillingHealth(data);
  if (!health) return null;
  const env = serverEnv();
  const alerts = Boolean(env.PLATFORM_ALERT_EMAIL && env.RESEND_API_KEY && env.EMAIL_FROM);
  return billingHealthLines(health, { alerts, stripe: getStripeBilling().ok }, Date.now());
}
