import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/server/supabase-admin";
import type { BillingNotifier } from "./notifier";
import { currentSubscription, deriveBillingState } from "./state";

/**
 * Audit finding F2: a business that is suspended, or whose billing state is `lapsed` (grace over, unpaid, or canceled),
 * still gets its calls answered and its texts sent, because nothing stops service on lapse (the owner has not ruled yet
 * whether it should). Nothing here stops or blocks anything and usage is booked as before: the billing job only tells the
 * platform admin, at most once per business per UTC day, so staff can turn the number's routing off by hand (runbook:
 * docs/09-operations.md, "A lapsed or suspended business still takes calls").
 */

/** How far back "still receives calls or sends texts" looks; the dedupe key is per UTC day, so one alert a day at most. */
export const LAPSED_SERVICE_WINDOW_HOURS = 24;
/** Bounds one run's reads; at launch scale far above the number of businesses that can be lapsed. */
const READ_LIMIT = 200;

export interface LapsedBusiness {
  tenantId: string;
}

export interface LapsedServiceStore {
  /**
   * Businesses that are suspended or whose derived billing state is lapsed. Never one that is merely ending, in grace or
   * unsubscribed. `capped` is true when a read hit its limit, so some may be missing.
   */
  listLapsed(graceDays: number, now: Date): Promise<{ businesses: LapsedBusiness[]; capped: boolean }>;
  /** What the business did since `since`: calls received, texts sent (caller texts and owner texts). */
  activitySince(tenantId: string, since: Date): Promise<{ calls: number; texts: number }>;
}

type SubRow = { tenant_id: string; status: string; pause_collection: boolean; cancel_at_period_end: boolean; past_due_since: string | null; created_at: string };

export function createLapsedServiceStore(client: SupabaseClient = createServiceClient()): LapsedServiceStore {
  const count = async (query: PromiseLike<{ count: number | null; error: unknown }>) => {
    const { count: n, error } = await query;
    if (error) throw new Error("billing read failed");
    return n ?? 0;
  };
  return {
    async listLapsed(graceDays, now) {
      const { data: suspended, error: sError } = await client.from("tenants").select("id").eq("status", "suspended").limit(READ_LIMIT);
      if (sError) throw new Error("billing read failed");
      // Only a business with a finished or failing subscription can be lapsed; its other rows decide (a new live one means it paid again).
      const { data: failing, error: fError } = await client
        .from("billing_subscriptions")
        .select("tenant_id")
        .in("status", ["canceled", "unpaid", "past_due"])
        .order("updated_at", { ascending: false })
        .limit(READ_LIMIT);
      if (fError) throw new Error("billing read failed");
      const suspendedIds = new Set(((suspended ?? []) as Array<{ id: string }>).map((r) => r.id));
      const candidates = [...new Set([...suspendedIds, ...((failing ?? []) as Array<{ tenant_id: string }>).map((r) => r.tenant_id)])];
      const capped = (suspended ?? []).length >= READ_LIMIT || (failing ?? []).length >= READ_LIMIT;
      if (capped) console.error("lapsed_service_read_cap_hit"); // a fixed word only: never a tenant id or caller data
      if (candidates.length === 0) return { businesses: [], capped };
      const { data: subs, error: rError } = await client
        .from("billing_subscriptions")
        .select("tenant_id, status, pause_collection, cancel_at_period_end, past_due_since, created_at")
        .in("tenant_id", candidates);
      if (rError) throw new Error("billing read failed");
      const byTenant = new Map<string, SubRow[]>();
      for (const row of (subs ?? []) as SubRow[]) byTenant.set(row.tenant_id, [...(byTenant.get(row.tenant_id) ?? []), row]);
      const out: LapsedBusiness[] = [];
      for (const tenantId of candidates) {
        if (suspendedIds.has(tenantId)) {
          out.push({ tenantId });
          continue;
        }
        const sub = currentSubscription(byTenant.get(tenantId) ?? []);
        const state = deriveBillingState(
          sub && { status: sub.status, pauseCollection: sub.pause_collection, cancelAtPeriodEnd: sub.cancel_at_period_end, pastDueSince: sub.past_due_since },
          { graceDays, now },
        );
        if (state === "lapsed") out.push({ tenantId });
      }
      return { businesses: out, capped };
    },
    async activitySince(tenantId, since) {
      const at = since.toISOString();
      const calls = await count(client.from("calls").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).gte("sort_at", at));
      const callerTexts = await count(client.from("caller_texts").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).gte("sent_at", at));
      const ownerTexts = await count(
        client.from("notification_deliveries").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("channel", "sms").gte("sent_at", at),
      );
      return { calls, texts: callerTexts + ownerTexts };
    },
  };
}

export interface LapsedServiceSummary {
  /** Suspended or lapsed businesses found. */
  lapsed: number;
  /** Of those, how many had calls or texts in the window. */
  active: number;
  /** A read hit its limit, so a lapsed business may have been missed. The billing job counts it as an error. */
  capped: boolean;
  /** Alerts recorded (or already recorded today under the same key: the notifier does not say which) rather than failed. */
  alerted: number;
}

/**
 * One alert (`service_after_lapse`, platform admin only) per business per UTC day for a suspended or lapsed business that
 * received a call or sent a text in the last 24 hours. A business that is none of those, or is quiet, raises nothing.
 */
export async function runLapsedServiceAlerts(deps: { store: LapsedServiceStore; notifier: BillingNotifier; graceDays: number; now: Date }): Promise<LapsedServiceSummary> {
  const { businesses, capped } = await deps.store.listLapsed(deps.graceDays, deps.now);
  const summary: LapsedServiceSummary = { lapsed: businesses.length, active: 0, alerted: 0, capped };
  const since = new Date(deps.now.getTime() - LAPSED_SERVICE_WINDOW_HOURS * 3_600_000);
  const day = deps.now.toISOString().slice(0, 10);
  for (const business of businesses) {
    const { calls, texts } = await deps.store.activitySince(business.tenantId, since);
    if (calls + texts === 0) continue;
    summary.active += 1;
    const result = await deps.notifier.notify({
      kind: "service_after_lapse",
      tenantId: business.tenantId,
      subjectId: null,
      dedupeKey: `service_after_lapse:${business.tenantId}:${day}`,
    });
    if (result !== "failed") summary.alerted += 1;
  }
  return summary;
}
