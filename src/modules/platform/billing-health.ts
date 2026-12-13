import { z } from "zod";
import { formatDateTime } from "@/lib/format";
import { BILLING_JOB_INTERVAL_MINUTES, BILLING_RECONCILE_INTERVAL_MINUTES, isHeartbeatStale } from "@/modules/billing/reconcile";

/** What the platform admin start page says about billing: alerts nobody has been told about and the two billing jobs' heartbeats. */

const Beat = z.object({ last_run_at: z.string().nullable(), last_result: z.string().nullable() }).nullable();
const Answer = z.object({ ok: z.literal(true), undelivered: z.number().int().min(0), billing_job: Beat, reconcile_job: Beat });
export type BillingHealth = z.infer<typeof Answer>;

/** Null for anything but the database's own answer (a refusal, an error, an unreadable shape). */
export function parseBillingHealth(data: unknown): BillingHealth | null {
  const r = Answer.safeParse(data);
  return r.success ? r.data : null;
}

function jobLine(name: string, beat: z.infer<typeof Beat>, intervalMinutes: number, nowMs: number): { text: string; well: boolean } {
  if (!beat?.last_run_at) return { text: `${name} has not run yet.`, well: false };
  const when = `${formatDateTime(beat.last_run_at, "UTC")} UTC`;
  if (isHeartbeatStale(beat.last_run_at, intervalMinutes, nowMs)) {
    return { text: `${name} last ran ${when}. It should run every ${intervalMinutes} minutes, so it may have stopped.`, well: false };
  }
  return beat.last_result === "ok"
    ? { text: `${name} last ran ${when} and ended well.`, well: true }
    : { text: `${name} last ran ${when} and ended with problems.`, well: false };
}

/** `alertsConfigured` is whether the server has the alert address and the email key (never the address itself). */
export function billingHealthLines(health: BillingHealth, alertsConfigured: boolean, nowMs: number): { quiet: boolean; lines: string[] } {
  const jobs = [
    jobLine("The billing job", health.billing_job, BILLING_JOB_INTERVAL_MINUTES, nowMs),
    jobLine("The Stripe reconcile job", health.reconcile_job, BILLING_RECONCILE_INTERVAL_MINUTES, nowMs),
  ];
  if (health.undelivered === 0 && alertsConfigured && jobs.every((j) => j.well)) {
    return { quiet: true, lines: ["No billing alerts are waiting, and both billing jobs ended well."] };
  }
  const lines: string[] = [];
  if (health.undelivered > 0) {
    lines.push(`${health.undelivered} billing ${health.undelivered === 1 ? "alert has" : "alerts have"} not been sent.`);
  }
  if (!alertsConfigured) {
    lines.push("The alert address or the email key is not set, so billing alerts cannot be emailed. Set them in hosting.");
  }
  return { quiet: false, lines: [...lines, ...jobs.map((j) => j.text)] };
}
