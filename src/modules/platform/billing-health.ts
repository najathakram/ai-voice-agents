import { z } from "zod";
import { formatDateTime } from "@/lib/format";
import { BILLING_JOB_INTERVAL_MINUTES, BILLING_RECONCILE_INTERVAL_MINUTES, isHeartbeatStale } from "@/modules/billing/reconcile";

/** What the platform admin start page says about billing: alerts nobody has been told about and the two billing jobs' heartbeats. */

const Beat = z.object({ last_run_at: z.string().nullable(), last_result: z.string().nullable() }).nullable();
const Answer = z.object({ ok: z.literal(true), undelivered: z.number().int().min(0), refunds_waiting: z.number().int().min(0), billing_job: Beat, reconcile_job: Beat });
export type BillingHealth = z.infer<typeof Answer>;

/** Null for anything but the database's own answer (a refusal, an error, an unreadable shape). */
export function parseBillingHealth(data: unknown): BillingHealth | null {
  const r = Answer.safeParse(data);
  return r.success ? r.data : null;
}

/** The /admin name for a `recording_refusal_not_saved` row whose key ends ":delete" (Q124). Not a database kind. */
export const STUCK_DELETE_KIND = "recording_delete_stuck";

/** A billing alert still waiting: its kind and the business it is about (null for none). Never the dedupe key or any Stripe id. */
export type WaitingAlert = { kind: string; tenantId: string | null };

/** "platform_payment_failed" reads "Payment failed". */
export function alertKindLabel(kind: string): string {
  if (kind === "service_after_lapse") return "Lapsed or suspended, still taking calls";
  if (kind === "recording_refusal_not_saved") return "Recording refusal may not be saved";
  if (kind === STUCK_DELETE_KIND) return "A recording delete has not gone through";
  if (kind === "service_held") return "Out of service: holding line on, follow the runbook";
  if (kind === "service_switch_failed") return "Receptionist could not be switched or restored";
  const words = kind.replace(/^platform_/, "").replaceAll("_", " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Billing alert";
}

function jobLine(name: string, beat: z.infer<typeof Beat>, intervalMinutes: number, nowMs: number): { text: string; well: boolean } {
  if (!beat?.last_run_at) return { text: `${name} has not run yet.`, well: false };
  const when = `${formatDateTime(beat.last_run_at, "UTC")} UTC`;
  if (isHeartbeatStale(beat.last_run_at, intervalMinutes, nowMs)) {
    return { text: `${name} last ran ${when}. It should run every ${intervalMinutes} minutes, so it may have stopped.`, well: false };
  }
  if (beat.last_result === "not_configured") {
    return { text: `${name} last ran ${when} and skipped its Stripe work because Stripe was not set up.`, well: false };
  }
  return beat.last_result === "ok"
    ? { text: `${name} last ran ${when} and ended well.`, well: true }
    : { text: `${name} last ran ${when} and ended with problems.`, well: false };
}

/**
 * `set.alerts` is whether the server has the alert address, the email key and the sender address (never the address itself); `set.stripe`
 * whether Stripe is usable now. A heartbeat can be older than a change to the key, so a missing Stripe is said apart and is never quiet.
 */
export function billingHealthLines(health: BillingHealth, set: { alerts: boolean; stripe: boolean }, nowMs: number): { quiet: boolean; lines: string[] } {
  const jobs = [
    jobLine("The billing job", health.billing_job, BILLING_JOB_INTERVAL_MINUTES, nowMs),
    jobLine("The Stripe reconcile job", health.reconcile_job, BILLING_RECONCILE_INTERVAL_MINUTES, nowMs),
  ];
  if (health.undelivered === 0 && health.refunds_waiting === 0 && set.alerts && set.stripe && jobs.every((j) => j.well)) {
    return { quiet: true, lines: ["No billing alerts are waiting, and both billing jobs ended well."] };
  }
  const lines: string[] = [];
  if (health.refunds_waiting > 0) {
    lines.push(`${health.refunds_waiting} ${health.refunds_waiting === 1 ? "refund needs" : "refunds need"} a decision.`);
  }
  if (health.undelivered > 0) {
    lines.push(`${health.undelivered} billing ${health.undelivered === 1 ? "alert has" : "alerts have"} not been sent.`);
  }
  if (!set.alerts) {
    lines.push("The alert address, email key or sender address is not set, so billing alerts cannot be emailed. Set them in hosting.");
  }
  if (!set.stripe) {
    lines.push("Stripe is not set up here, so the billing jobs skip their Stripe work. Set the Stripe key in hosting.");
  }
  return { quiet: false, lines: [...lines, ...jobs.map((j) => j.text)] };
}
