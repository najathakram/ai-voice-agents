import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getActivePlan } from "./plan";
import { currentSubscription, deriveBillingState } from "./state";

/**
 * Q104: the ONE "is this business in service" decision (L-051). Out of service = suspended, or billing state `lapsed`
 * (canceled with the paid period over, unpaid, or past grace). Everything else is in service: no subscription (onboarding,
 * made by hand before paying), trial, active, ending (canceled but paid to the end), grace, collection paused.
 */
export interface SubscriptionFacts {
  status: string;
  pause_collection: boolean;
  cancel_at_period_end: boolean;
  past_due_since: string | null;
  created_at: string;
}
export const SUBSCRIPTION_FACTS = "status, pause_collection, cancel_at_period_end, past_due_since, created_at";

export type OutOfService = "suspended" | "lapsed";
export type ServiceState = "in_service" | OutOfService | "unknown";

/**
 * The subscription rows that say something about service. A checkout that was started and never paid (incomplete, or expired)
 * does not: it must not hide an older canceled subscription and give the service back.
 */
const current = <T extends SubscriptionFacts>(rows: readonly T[]) =>
  currentSubscription(rows.filter((r) => r.status !== "incomplete" && r.status !== "incomplete_expired"));

export function outOfService(
  tenantStatus: string | null | undefined,
  subscriptions: readonly SubscriptionFacts[],
  options: { graceDays: number; now: Date },
): OutOfService | null {
  if (tenantStatus === "suspended") return "suspended";
  const sub = current(subscriptions);
  const state = deriveBillingState(
    sub && { status: sub.status, pauseCollection: sub.pause_collection, cancelAtPeriodEnd: sub.cancel_at_period_end, pastDueSince: sub.past_due_since },
    options,
  );
  return state === "lapsed" ? "lapsed" : null;
}

/** Reads one business's facts. `unknown` when they cannot be read: it is logged with a fixed word, never an id. */
export async function readServiceState(client: SupabaseClient, tenantId: string, now: Date = new Date()): Promise<ServiceState> {
  try {
    const [tenant, subs] = await Promise.all([
      client.from("tenants").select("status").eq("id", tenantId).maybeSingle(),
      client.from("billing_subscriptions").select(SUBSCRIPTION_FACTS).eq("tenant_id", tenantId),
    ]);
    if (tenant.error) throw new Error("tenant");
    const status = (tenant.data as { status?: string } | null)?.status;
    // Suspension is definitive on its own: a failed billing read does not undo it.
    if (status === "suspended") return "suspended";
    if (subs.error) throw new Error("subscriptions");
    const rows = (subs.data ?? []) as SubscriptionFacts[];
    // The grace days matter for past_due only, so the plan is read only then.
    const graceDays = current(rows)?.status === "past_due" ? (await getActivePlan(client)).graceDays : 0;
    return outOfService(status, rows, { graceDays, now }) ?? "in_service";
  } catch {
    console.error("service_state_read_failed");
    return "unknown";
  }
}

/** The fail direction every caller-facing path uses: a state that cannot be read never cuts off a paying business. */
export async function isInService(client: SupabaseClient, tenantId: string, now: Date = new Date()): Promise<boolean> {
  const state = await readServiceState(client, tenantId, now);
  return state === "in_service" || state === "unknown";
}
