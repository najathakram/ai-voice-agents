import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { INBOX_RETENTION_DAYS } from "./thresholds";

export interface TenantStatus {
  delayed: boolean;
  /** ISO time the delay was first shown; null when normal. */
  since: string | null;
}

/**
 * Whether new calls are late for this business. Reads the snapshot through the member-checked RPC with the
 * person's own session. A failed read shows nothing: the screen never claims a status it could not read.
 */
export async function getTenantStatus(tenantId: string): Promise<TenantStatus> {
  return queryTenantStatus(await createClient(), tenantId);
}

export async function queryTenantStatus(supabase: SupabaseClient, tenantId: string): Promise<TenantStatus> {
  const { data, error } = await supabase.rpc("ops_tenant_status", { p_tenant_id: tenantId });
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row || typeof row !== "object") return { delayed: false, since: null };
  const r = row as { delayed?: unknown; since?: unknown };
  return {
    delayed: r.delayed === true,
    since: typeof r.since === "string" ? r.since : null,
  };
}

/** Recomputes the snapshot once (service role). Counts only. */
export async function refreshOpsStatus(service: SupabaseClient): Promise<{ globalDelayed: boolean; bad: boolean; delayedTenants: number }> {
  const { data, error } = await service.rpc("ops_status_refresh_service");
  if (error || !data || typeof data !== "object") throw new Error("ops_status_refresh_failed");
  const d = data as { global_delayed?: unknown; bad?: unknown; delayed_tenants?: unknown };
  return {
    globalDelayed: d.global_delayed === true,
    bad: d.bad === true,
    delayedTenants: typeof d.delayed_tenants === "number" ? d.delayed_tenants : 0,
  };
}

/** Deletes processed inbox rows older than the retention window (service role). Returns the count. */
export async function purgeProcessedInbox(service: SupabaseClient, days = INBOX_RETENTION_DAYS): Promise<{ purged: number }> {
  const { data, error } = await service.rpc("ops_purge_inbox_service", { p_days: days });
  if (error || typeof data !== "number") throw new Error("inbox_purge_failed");
  return { purged: data };
}

export interface LaneMetrics {
  failed: number;
  dead: number;
  pending: number;
  oldest_due_seconds: number | null;
}

/** Aggregates only: counts, ages and percentiles. No tenant id, call id, caller data or error text. */
export interface OpsMetrics {
  generated_at: string;
  delayed: boolean;
  delayed_tenants: number;
  evaluated_at: string | null;
  lag: { samples: number; p50_seconds: number | null; p95_seconds: number | null };
  lanes: Record<string, LaneMetrics>;
  calls_without_full_snapshot_1h: number;
  reconcile: {
    never_ran: boolean;
    projects: Array<{ scope: string; cursor_age_seconds: number | null; last_run_age_seconds: number | null; last_result: string | null; unmapped: number | null }>;
    rows_waiting: number;
  };
  recording_jobs: { pending: number; dead: number; oldest_seconds: number | null; warn: boolean };
  /** Null means "Not measured yet" (no tool call table on this branch). Never shown as zero. */
  tool_call_p95_seconds: number | null;
}

function asMetrics(data: unknown): OpsMetrics {
  if (!data || typeof data !== "object" || !("lag" in data) || !("lanes" in data)) throw new Error("ops_metrics_failed");
  return data as OpsMetrics;
}

/** For the outside monitor route: service role, no signed-in user. */
export async function fetchOpsMetricsService(service: SupabaseClient): Promise<OpsMetrics> {
  const { data, error } = await service.rpc("ops_metrics_service");
  if (error) throw new Error("ops_metrics_failed");
  return asMetrics(data);
}

/** For the staff panel: the signed-in platform admin's own session (the function refuses anyone else). */
export async function fetchOpsMetricsAdmin(supabase: SupabaseClient): Promise<OpsMetrics> {
  const { data, error } = await supabase.rpc("ops_metrics_admin");
  if (error) throw new Error("ops_metrics_failed");
  return asMetrics(data);
}
