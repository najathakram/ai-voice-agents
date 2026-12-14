import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/server/supabase-admin";
import { periodFigures } from "./money";
import { usageKindFor, type BillingNotifier } from "./notifier";
import type { BillingPlan } from "./types";

/**
 * The usage steps of the billing job: book completed calls into their billing period, and send each threshold alert once
 * per period. The booking rules themselves (which calls count, adjustments after a close) live in the SQL function
 * usage_book_calls and are proved by pgTAP; this file only drives it. Every minute figure comes from money.ts, the one
 * rounding function set, so the alert fires at the same minutes the page shows and the charge uses.
 */

export interface BookResult {
  scanned: number;
  booked: number;
  adjusted: number;
  waiting: number;
  hasMore: boolean;
}

export interface AlertPeriod {
  tenantId: string;
  periodId: string;
  usedSeconds: number;
  allowanceMinutes: number;
  /** threshold (as text) -> when it was marked. */
  alertSent: Record<string, string>;
}

export interface UsageStore {
  /** Businesses with a subscription whose usage has started. */
  listTenantsToBook(): Promise<string[]>;
  bookCalls(tenantId: string, limit: number): Promise<BookResult>;
  /**
   * Open periods that have started by `nowIso`, including one that has ended but is not closed yet (it waits out its settle
   * time): the job runs every 15 minutes, so the last crossing of a period is only ever seen after its end.
   */
  listAlertCandidates(nowIso: string): Promise<AlertPeriod[]>;
  /** True the first time a threshold is marked for a period. */
  markAlert(tenantId: string, periodId: string, threshold: number): Promise<boolean>;
}

export const BOOK_BATCH = 200;
/** A run books at most this many batches per business, so one busy business cannot starve the others. */
export const BOOK_MAX_ROUNDS = 5;

export function createUsageStore(client: SupabaseClient = createServiceClient()): UsageStore {
  return {
    async listTenantsToBook() {
      const { data, error } = await client
        .from("billing_subscriptions")
        .select("tenant_id")
        .not("usage_start_at", "is", null)
        .not("status", "in", "(incomplete,incomplete_expired)");
      if (error) throw new Error("billing read failed");
      return [...new Set((data ?? []).map((r) => String((r as { tenant_id: string }).tenant_id)))];
    },
    async bookCalls(tenantId, limit) {
      const { data, error } = await client.rpc("usage_book_calls", { p_tenant_id: tenantId, p_limit: limit });
      if (error || !data || typeof data !== "object") throw new Error("billing write failed");
      const r = data as Record<string, unknown>;
      return {
        scanned: Number(r.scanned ?? 0),
        booked: Number(r.booked ?? 0),
        adjusted: Number(r.adjusted ?? 0),
        waiting: Number(r.waiting ?? 0),
        hasMore: r.has_more === true,
      };
    },
    async listAlertCandidates(nowIso) {
      const { data, error } = await client
        .from("usage_periods")
        .select("id, tenant_id, used_seconds, allowance_minutes, alert_sent")
        .is("closed_at", null)
        .lte("period_start", nowIso);
      if (error) throw new Error("billing read failed");
      return (data ?? []).map((r) => {
        const row = r as {
          id: string;
          tenant_id: string;
          used_seconds: number | string;
          allowance_minutes: number;
          alert_sent: Record<string, string> | null;
        };
        return {
          tenantId: row.tenant_id,
          periodId: row.id,
          usedSeconds: Number(row.used_seconds),
          allowanceMinutes: row.allowance_minutes,
          alertSent: row.alert_sent ?? {},
        };
      });
    },
    async markAlert(tenantId, periodId, threshold) {
      const { data, error } = await client.rpc("usage_mark_alert", {
        p_tenant_id: tenantId,
        p_period_id: periodId,
        p_threshold: threshold,
      });
      if (error) throw new Error("billing write failed");
      return data === true;
    },
  };
}

export interface BookingSummary {
  tenants: number;
  booked: number;
  adjusted: number;
  waiting: number;
  failed: number;
}

/** Books calls for every business. One business failing never stops the others. */
export async function runUsageBooking(deps: { store: UsageStore }): Promise<BookingSummary> {
  const summary: BookingSummary = { tenants: 0, booked: 0, adjusted: 0, waiting: 0, failed: 0 };
  const tenants = await deps.store.listTenantsToBook();
  for (const tenantId of tenants) {
    summary.tenants += 1;
    try {
      for (let round = 0; round < BOOK_MAX_ROUNDS; round += 1) {
        const r = await deps.store.bookCalls(tenantId, BOOK_BATCH);
        summary.booked += r.booked;
        summary.adjusted += r.adjusted;
        summary.waiting += r.waiting;
        if (!r.hasMore) break;
      }
    } catch {
      summary.failed += 1;
    }
  }
  return summary;
}

/**
 * Whether the minutes used have reached `threshold` percent of the allowance. Integer arithmetic only. A plan with no
 * allowance has no percentage, so it never alerts.
 */
export function thresholdReached(usedMinutes: number, allowanceMinutes: number, threshold: number): boolean {
  if (allowanceMinutes <= 0) return false;
  return usedMinutes * 100 >= threshold * allowanceMinutes;
}

export interface AlertSummary {
  checked: number;
  sent: number;
  /** Alerts that are due but could not be handed over yet (no channel, or a failure); tried again next run. */
  pending: number;
}

/**
 * Sends each threshold alert once per period. When several thresholds are crossed at once, only the highest is sent and
 * the lower ones are marked with it (one email, not two). The mark is set only after the alert was handed over, so an
 * alert that could not go out (S4 not connected) goes out on a later run; the dedupe key makes a repeat send harmless.
 */
export async function runUsageAlerts(deps: {
  store: UsageStore;
  notifier: BillingNotifier;
  plan: BillingPlan;
  now: Date;
}): Promise<AlertSummary> {
  const summary: AlertSummary = { checked: 0, sent: 0, pending: 0 };
  const periods = await deps.store.listAlertCandidates(deps.now.toISOString());
  for (const p of periods) {
    summary.checked += 1;
    try {
      const { usedMinutes } = periodFigures(p.usedSeconds, p.allowanceMinutes, 0);
      const due = deps.plan.alertThresholds.filter(
        (t) => thresholdReached(usedMinutes, p.allowanceMinutes, t) && !(String(t) in p.alertSent),
      );
      const top = due.length > 0 ? Math.max(...due) : null;
      if (top === null) continue;
      const result = await deps.notifier.notify({
        kind: usageKindFor(top),
        tenantId: p.tenantId,
        subjectId: p.periodId,
        dedupeKey: `usage_${top}:${p.periodId}`,
      });
      if (result !== "sent") {
        summary.pending += 1;
        continue;
      }
      summary.sent += 1;
      for (const t of [...due].sort((a, b) => b - a)) await deps.store.markAlert(p.tenantId, p.periodId, t);
    } catch {
      summary.pending += 1;
    }
  }
  return summary;
}
