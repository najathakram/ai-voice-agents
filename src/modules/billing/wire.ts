import "server-only";
import { setBillingAlert } from "./events";
import { createBillingAlert, createBillingNotifier } from "./notifier";

let wired = false;

/**
 * Connects S5-B's alert hook to S5-C's notifier once per server instance. Every route that can run a Stripe handler
 * (the Stripe webhook, the inbox worker, the reconcile sweep) calls this first. The notifier never throws; any alert it
 * cannot deliver (no S4 sender, no tenant, a kind S4 does not take) is kept in billing_alerts, and both billing jobs
 * report the undelivered count.
 */
export function ensureBillingAlertWired(): void {
  if (wired) return;
  setBillingAlert(createBillingAlert(createBillingNotifier()));
  wired = true;
}
