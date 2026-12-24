import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { StripeBilling } from "@/integrations/stripe/billing";
import { createServiceClient } from "@/server/supabase-admin";
import { runLapsedServiceAlerts, type LapsedServiceStore, type LapsedServiceSummary } from "./lapsed-service";
import type { ServiceHoldSummary } from "@/modules/receptionist/service-hold";
import { OWNER_RETRY_KINDS, lapseAlertKey, type BillingNotificationKind, type BillingNotifier } from "./notifier";
import type { PlatformAlertStore, PlatformEmailSummary } from "./platform-alerts";
import { runOverage, type OverageStore, type OverageSummary } from "./overage";
import { runRefundSteps, type RefundStore, type RefundSummary } from "./refund";
import {
  BILLING_JOB_HEARTBEAT_SCOPE,
  BILLING_RECONCILE_INTERVAL_MINUTES,
  RECONCILE_HEARTBEAT_SCOPE,
  STRIPE_PROVIDER,
  isHeartbeatStale,
} from "./reconcile";
import { runUsageAlerts, runUsageBooking, type AlertSummary, type BookingSummary, type UsageStore } from "./usage";
import type { BillingPlan } from "./types";

/**
 * The billing job: book usage, send alerts, close periods and bill overage, run the D4 refund steps. Each step is isolated:
 * one that throws is counted and the others still run (a stuck refund must not stop usage booking). After the steps the job
 * writes its own heartbeat and checks the Stripe reconcile job's heartbeat, alerting `billing_job_stale` when that one has
 * not run for twice its interval. pg_cron runs it every 15 minutes (migration 20261212110000_billing_job_schedules.sql, through job_invoke) once an
 * environment's Vault secrets are stored; the heartbeats are what notices a job that stopped. Usage alerts run before periods close and
 * also cover a period that has ended but is not closed yet, so a crossing in its last minutes still alerts (once, by `alert_sent`).
 */

// The scopes, providers and intervals are written once, next to the reconcile job (src/modules/billing/reconcile.ts).

export interface HeartbeatStore {
  lastRun(scope: string): Promise<Date | null>;
  write(scope: string, at: Date, result: string): Promise<void>;
}

export function createHeartbeatStore(client: SupabaseClient = createServiceClient()): HeartbeatStore {
  return {
    async lastRun(scope) {
      const { data, error } = await client
        .from("provider_sync_state")
        .select("last_run_at")
        .eq("provider", STRIPE_PROVIDER)
        .eq("scope", scope)
        .maybeSingle();
      if (error) throw new Error("heartbeat read failed");
      const at = (data as { last_run_at: string | null } | null)?.last_run_at;
      return at ? new Date(at) : null;
    },
    async write(scope, at, result) {
      const { error } = await client
        .from("provider_sync_state")
        .upsert(
          { provider: STRIPE_PROVIDER, scope, last_run_at: at.toISOString(), last_result: result },
          { onConflict: "provider,scope" },
        );
      if (error) throw new Error("heartbeat write failed");
    },
  };
}

/** A past due subscription whose grace period is over. */
export interface LapsedSubscription {
  subscriptionId: string;
  tenantId: string;
  /** When this spell of past due began. A subscription that recovers and lapses again has a new one, so a new alert. */
  pastDueSince: string;
}

export interface LapseStore {
  /** Subscriptions still past_due whose past_due_since plus graceDays is at or before `now`. */
  listGraceOver(graceDays: number, now: Date): Promise<LapsedSubscription[]>;
}

export function createLapseStore(client: SupabaseClient = createServiceClient()): LapseStore {
  return {
    async listGraceOver(graceDays, now) {
      const cutoff = new Date(now.getTime() - graceDays * 86_400_000).toISOString();
      const { data, error } = await client
        .from("billing_subscriptions")
        .select("id, tenant_id, past_due_since")
        .eq("status", "past_due")
        .not("past_due_since", "is", null)
        .lte("past_due_since", cutoff)
        .order("past_due_since")
        .limit(200);
      if (error) throw new Error("billing read failed");
      return ((data ?? []) as Array<{ id: string; tenant_id: string; past_due_since: string }>).map((r) => ({
        subscriptionId: r.id,
        tenantId: r.tenant_id,
        pastDueSince: r.past_due_since,
      }));
    },
  };
}

export interface LapseSummary {
  found: number;
  alerted: number;
}

/**
 * Grace is over: the owner and the platform admin are told once per subscription (dedupe `lapsed:<subscription id>:<past_due_since>`). The
 * billing state is derived on read, so nothing is stored here and nothing about service changes; this is only the alert.
 */
export async function runLapseAlerts(deps: { store: LapseStore; notifier: BillingNotifier; plan: BillingPlan; now: Date }): Promise<LapseSummary> {
  const rows = await deps.store.listGraceOver(deps.plan.graceDays, deps.now);
  const summary: LapseSummary = { found: rows.length, alerted: 0 };
  for (const row of rows) {
    const result = await deps.notifier.notify({
      kind: "billing_lapsed",
      tenantId: row.tenantId,
      subjectId: row.subscriptionId,
      dedupeKey: lapseAlertKey(row),
    });
    if (result === "sent") summary.alerted += 1;
  }
  return summary;
}

/** An owner alert is handed over again for 24 hours from its row: the same limit the claim puts on an email, so nothing old goes out as news. */
export const OWNER_RETRY_HOURS = 24;
/** Bounds one run; the next run takes the next rows. */
export const OWNER_RETRY_LIMIT = 50;

export interface OwnerRetrySummary {
  found: number;
  sent: number;
  /** Rows past OWNER_RETRY_HOURS that were turned into one platform admin alert and closed. */
  expired: number;
}

/**
 * An owner alert whose hand-off failed and that nothing raises again (a failed payment, a plan that ended) is handed over
 * again with its own dedupe key, so asking twice never tells the owner twice. A row older than OWNER_RETRY_HOURS is not
 * sent as news: the platform admin is told once that an owner was not told (billing_attention, key built from the row's
 * key), and only then is the row closed, so a crash between the two repeats safely and the undelivered count returns to 0.
 * A failed admin alert leaves the row open for the next run.
 */
export async function runOwnerAlertRetry(deps: { store: PlatformAlertStore; notifier: BillingNotifier; now: Date }): Promise<OwnerRetrySummary> {
  const since = deps.now.getTime() - OWNER_RETRY_HOURS * 3_600_000;
  const rows = await deps.store.listUndelivered(OWNER_RETRY_KINDS, OWNER_RETRY_LIMIT);
  const summary: OwnerRetrySummary = { found: 0, sent: 0, expired: 0 };
  for (const row of rows) {
    if (Date.parse(row.createdAt) < since) {
      const told = await deps.notifier.notify({ kind: "billing_attention", tenantId: row.tenantId, subjectId: null, dedupeKey: `owner_not_told:${row.dedupeKey}` });
      if (told === "not_stored") continue;
      await deps.store.markDelivered(row.dedupeKey);
      summary.expired += 1;
      continue;
    }
    summary.found += 1;
    const result = await deps.notifier.notify({ kind: row.kind as BillingNotificationKind, tenantId: row.tenantId, subjectId: null, dedupeKey: row.dedupeKey });
    if (result === "sent") summary.sent += 1;
  }
  return summary;
}

export interface BillingJobDeps {
  usage: UsageStore;
  overage: OverageStore;
  refund: RefundStore;
  lapse: LapseStore;
  /** Suspended or lapsed businesses that still receive calls (alert only). */
  lapsedService: LapsedServiceStore;
  /** Q104: switches the live agent of an out-of-service business to the holding line, and back. */
  serviceHold: (notifier: BillingNotifier, now: Date) => Promise<ServiceHoldSummary>;
  /** The undelivered rows of billing_alerts (owner alerts handed over again). */
  alertStore: PlatformAlertStore;
  heartbeat: HeartbeatStore;
  /** Emails the platform admin alerts that are still undelivered (never throws for a failed send). */
  emailPlatformAlerts: () => Promise<PlatformEmailSummary>;
  /** How many recorded alerts have not been delivered (the notifier's own table). */
  countUndelivered: () => Promise<number>;
  /** Null when Stripe is not configured. */
  stripe: StripeBilling | null;
  getPlan: () => Promise<BillingPlan>;
  notifier: BillingNotifier;
  now: () => Date;
}

export interface BillingJobResult {
  booking: BookingSummary | { error: true };
  alerts: AlertSummary | { error: true };
  overage: OverageSummary | { error: true };
  refunds: RefundSummary | { error: true };
  lapses: LapseSummary | { error: true };
  lapsedService: LapsedServiceSummary | { error: true };
  serviceHold: ServiceHoldSummary | { error: true };
  ownerAlerts: OwnerRetrySummary | { error: true };
  platformEmail: PlatformEmailSummary | { error: true };
  reconcileStale: boolean;
  /** Alerts nobody has been told about, from billing_alerts. -1 when it could not be read. */
  undelivered_alerts: number;
  errors: number;
}

async function isolated<T>(fn: () => Promise<T>): Promise<T | { error: true }> {
  try {
    return await fn();
  } catch {
    return { error: true };
  }
}

function failed(x: unknown): boolean {
  return typeof x === "object" && x !== null && "error" in x && (x as { error?: unknown }).error === true;
}

/** Counts the notifications that came back "failed" (not delivered) or "not_stored", so the job reports them as errors. */
function countFailures(notifier: BillingNotifier): { notifier: BillingNotifier; failures: () => number } {
  let failed = 0;
  return {
    notifier: {
      async notify(n) {
        const result = await notifier.notify(n);
        // An overage alert that was not saved makes its step throw, so it is already in that step's `errors`.
        if (result === "failed" || (result === "not_stored" && n.kind !== "overage_not_billed")) failed += 1;
        return result;
      },
    },
    failures: () => failed,
  };
}

export async function runBillingJob(rawDeps: BillingJobDeps): Promise<BillingJobResult> {
  const counted = countFailures(rawDeps.notifier);
  const deps: BillingJobDeps = { ...rawDeps, notifier: counted.notifier };
  const now = deps.now();
  let planPromise: Promise<BillingPlan> | null = null;
  const plan = () => (planPromise ??= deps.getPlan());

  const booking = await isolated(() => runUsageBooking({ store: deps.usage }));
  const alerts = await isolated(async () =>
    runUsageAlerts({ store: deps.usage, notifier: deps.notifier, plan: await plan(), now }),
  );
  const overage = await isolated(async () =>
    runOverage({ store: deps.overage, stripe: deps.stripe, plan: await plan(), notifier: deps.notifier, now }),
  );
  const refunds = await isolated(async () =>
    runRefundSteps({ store: deps.refund, stripe: deps.stripe, plan: await plan(), notifier: deps.notifier, now }),
  );

  const lapses = await isolated(async () =>
    runLapseAlerts({ store: deps.lapse, notifier: deps.notifier, plan: await plan(), now }),
  );

  const lapsedService = await isolated(async () =>
    runLapsedServiceAlerts({ store: deps.lapsedService, notifier: deps.notifier, graceDays: (await plan()).graceDays, now }),
  );

  const serviceHold = await isolated(() => deps.serviceHold(deps.notifier, now));

  const ownerAlerts = await isolated(() => runOwnerAlertRetry({ store: deps.alertStore, notifier: deps.notifier, now }));

  let reconcileStale = false;
  try {
    reconcileStale = isHeartbeatStale((await deps.heartbeat.lastRun(RECONCILE_HEARTBEAT_SCOPE))?.toISOString() ?? null, BILLING_RECONCILE_INTERVAL_MINUTES, now.getTime());
    if (reconcileStale) {
      const day = now.toISOString().slice(0, 10);
      await deps.notifier.notify({
        kind: "billing_job_stale",
        tenantId: null,
        subjectId: null,
        dedupeKey: `billing_job_stale:${RECONCILE_HEARTBEAT_SCOPE}:${day}`,
      });
    }
  } catch {
    // A heartbeat that cannot be read is reported as stale in the answer; the other steps already ran.
    reconcileStale = true;
  }

  const stepErrors = [booking, alerts, overage, refunds, lapses, lapsedService, serviceHold, ownerAlerts].filter(failed).length
    + ("failed" in booking ? booking.failed : 0) + ("errors" in overage ? overage.errors : 0) + ("errors" in refunds ? refunds.errors : 0)
    + ("failed" in serviceHold ? serviceHold.failed + serviceHold.unknown : 0) + ("capped" in lapsedService && lapsedService.capped ? 1 : 0) + counted.failures();
  // The heartbeat is seen only by whoever opens /admin, so a failing step is also mailed, once per UTC day.
  // `rawDeps.notifier` on purpose: this alert must not change the count.
  if (stepErrors > 0) await rawDeps.notifier.notify({ kind: "billing_attention", tenantId: null, subjectId: null, dedupeKey: `billing_job_errors:${now.toISOString().slice(0, 10)}` });

  // After every step that records alerts, before the count, so what was just sent is not counted.
  const platformEmail = await isolated(() => deps.emailPlatformAlerts());

  // Counted last, so alerts this very run recorded are included.
  let undelivered = -1;
  try {
    undelivered = await deps.countUndelivered();
  } catch {
    // Reported as -1 and counted as an error below.
  }

  const errors = stepErrors + (failed(platformEmail) ? 1 : 0) + ("failed" in platformEmail && platformEmail.failed > 0 ? 1 : 0) + (undelivered < 0 ? 1 : 0);
  try {
    await deps.heartbeat.write(BILLING_JOB_HEARTBEAT_SCOPE, now, errors > 0 ? `errors:${errors}` : deps.stripe ? "ok" : "not_configured");
  } catch {
    // The heartbeat is how a stopped job is noticed; failing to write it is itself an error in the answer.
    return { booking, alerts, overage, refunds, lapses, lapsedService, serviceHold, ownerAlerts, platformEmail, reconcileStale, undelivered_alerts: undelivered, errors: errors + 1 };
  }
  return { booking, alerts, overage, refunds, lapses, lapsedService, serviceHold, ownerAlerts, platformEmail, reconcileStale, undelivered_alerts: undelivered, errors };
}
