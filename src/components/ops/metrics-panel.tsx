import { Fragment } from "react";
import type { OpsMetrics } from "@/modules/ops/metrics";
import { RECORDING_JOB_WARN_SECONDS } from "@/modules/ops/thresholds";

/** "4 min", "2 h 5 min", "Not measured yet" for null. Staff view: seconds are fine here, tenants never see this. */
export function formatAge(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "Not measured yet";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

function Row({ label, value, warn = false }: { label: string; value: React.ReactNode; warn?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b py-2 last:border-b-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={warn ? "tabular text-sm font-medium text-warning" : "tabular text-sm font-medium"}>{value}</dd>
    </div>
  );
}

/**
 * Staff metrics for the platform admin: queue lag, lanes, reconcile, recordings. Aggregates only (the function
 * behind it returns no tenant, call or caller data). Mounted by the admin area in a later slice; this slice adds no page.
 */
export function MetricsPanel({ metrics }: { metrics: OpsMetrics }) {
  const lanes = Object.entries(metrics.lanes).sort(([a], [b]) => a.localeCompare(b));
  const recordingWarn = metrics.recording_jobs.warn || (metrics.recording_jobs.oldest_seconds ?? 0) > RECORDING_JOB_WARN_SECONDS;
  return (
    <section aria-labelledby="ops-metrics-heading" className="flex flex-col gap-4 rounded-lg border bg-card p-4">
      <h2 id="ops-metrics-heading" className="text-base font-semibold">Operations</h2>
      <dl>
        <Row label="Status" value={metrics.delayed ? "Delayed" : "Normal"} warn={metrics.delayed} />
        <Row label="Businesses delayed" value={metrics.delayed_tenants} warn={metrics.delayed_tenants > 0} />
        <Row label="Lag, middle (last 30 min)" value={formatAge(metrics.lag.p50_seconds)} />
        <Row label="Lag, slowest 5% (last 30 min)" value={`${formatAge(metrics.lag.p95_seconds)} from ${metrics.lag.samples} calls`} />
        <Row label="Calls without full details after 1 h" value={metrics.calls_without_full_snapshot_1h} warn={metrics.calls_without_full_snapshot_1h > 0} />
        <Row label="Tool call, slowest 5%" value={formatAge(metrics.tool_call_p95_seconds)} />
      </dl>

      <div>
        <h3 className="text-sm font-medium">Queue lanes</h3>
        <dl>
          {lanes.length === 0 && <Row label="All lanes" value="Empty" />}
          {lanes.map(([lane, l]) => (
            <Row
              key={lane}
              label={`${lane}: failed, dead, waiting`}
              value={`${l.failed}, ${l.dead}, ${l.pending} (oldest due ${l.oldest_due_seconds === null ? "none" : formatAge(l.oldest_due_seconds)})`}
              warn={l.dead > 0}
            />
          ))}
        </dl>
      </div>

      <div>
        <h3 className="text-sm font-medium">Reconcile</h3>
        <dl>
          <Row label="Has run" value={metrics.reconcile.never_ran ? "Never ran" : "Yes"} warn={metrics.reconcile.never_ran} />
          <Row label="Rows waiting" value={metrics.reconcile.rows_waiting} />
          {metrics.reconcile.projects.map((p) => (
            <Fragment key={p.scope}>
              <Row label={p.scope} value={`cursor ${formatAge(p.cursor_age_seconds)} old, last run ${formatAge(p.last_run_age_seconds)} ago`} />
              <Row label={`${p.scope}: skipped, agent not mapped`} value={p.unmapped ?? "Not measured yet"} warn={(p.unmapped ?? 0) > 0} />
            </Fragment>
          ))}
        </dl>
      </div>

      <div>
        <h3 className="text-sm font-medium">Recording copies</h3>
        <dl>
          <Row label="Waiting" value={metrics.recording_jobs.pending} />
          <Row label="Dead" value={metrics.recording_jobs.dead} warn={metrics.recording_jobs.dead > 0} />
          <Row label="Oldest waiting" value={metrics.recording_jobs.oldest_seconds === null ? "None" : formatAge(metrics.recording_jobs.oldest_seconds)} warn={recordingWarn} />
        </dl>
      </div>
    </section>
  );
}
