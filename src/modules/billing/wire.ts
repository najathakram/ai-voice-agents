import "server-only";
import { setBillingAlert } from "./events";
import { createBillingAlert, createBillingNotifier } from "./notifier";

let wired = false;

/**
 * Connects S5-B's alert hook to S5-C's notifier once per server instance. processInboxBatch and the reconcile sweep call this first,
 * so every route that can run a Stripe handler is covered. The notifier never throws; any alert it
 * cannot deliver (no S4 sender, no tenant, a kind S4 does not take) is kept in billing_alerts, and both billing jobs
 * report the undelivered count.
 */
export function ensureBillingAlertWired(): void {
  if (wired) return;
  setBillingAlert(createBillingAlert(createBillingNotifier()));
  wired = true;
}
