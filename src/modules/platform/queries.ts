import "server-only";
import { createClient } from "@/lib/supabase/server";
import { getStripeBilling } from "@/integrations/stripe/client";
import { getConfig } from "@/server/config";
import { billingHealthLines, parseBillingHealth, STUCK_DELETE_KIND, type WaitingAlert } from "./billing-health";
import { parsePausedSenders, type PausedSender } from "./paused-senders";
import { parseTenant, parseTenantList, type PlatformTenant } from "./model";
import { parseRefundReview, type RefundReview } from "./refund-review";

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
export async function loadBillingLines(): Promise<{ quiet: boolean; lines: string[]; waiting: WaitingAlert[] } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_billing_health");
  const health = error ? null : parseBillingHealth(data);
  if (!health) return null;
  const env = await getConfig(); // the one service-client read under /admin: the stored provider values
  const alerts = Boolean(env.PLATFORM_ALERT_EMAIL && env.RESEND_API_KEY && env.EMAIL_FROM);
  // Which alerts are waiting: kind and business only (the dedupe key is read to name a stuck delete and never returned). RLS lets only a platform admin read them.
  const { data: rows, error: alertsError } = await supabase.from("billing_alerts").select("kind, tenant_id, dedupe_key").is("delivered_at", null).order("created_at", { ascending: false }).limit(20);
  // Null shows the page's "could not be loaded" line and keeps the tenant list; never a count with an empty list.
  if (alertsError) return null;
  const waiting = (rows ?? []).map((r) => ({
    kind: r.kind === "recording_refusal_not_saved" && String(r.dedupe_key).endsWith(":delete") ? STUCK_DELETE_KIND : (r.kind as string),
    tenantId: (r.tenant_id as string | null) ?? null,
  }));
  return { ...billingHealthLines(health, { alerts, stripe: (await getStripeBilling()).ok }, Date.now()), waiting };
}

/** Text senders the breaker has paused. Each call is recorded by the database. Null when it cannot be read (never an empty list). */
export async function loadPausedSenders(): Promise<PausedSender[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_paused_senders");
  return error ? null : parsePausedSenders(data);
}

/** The setup fee refund card, read live (today's calls, not the evidence saved at proposal). "absent": no refund row. Null: it could not be read. */
export async function loadRefundReview(tenantId: string): Promise<RefundReview | "absent" | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_refund_review", { p_tenant_id: tenantId });
  return error ? null : parseRefundReview(data);
}
