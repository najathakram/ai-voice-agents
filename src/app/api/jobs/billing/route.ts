import { NextResponse, type NextRequest } from "next/server";
import { getStripeBilling } from "@/integrations/stripe/client";
import { createHeartbeatStore, createLapseStore, runBillingJob } from "@/modules/billing/job";
import { createLapsedServiceStore } from "@/modules/billing/lapsed-service";
import { countUndeliveredAlerts, createBillingNotifier } from "@/modules/billing/notifier";
import { createOverageStore } from "@/modules/billing/overage";
import { getActivePlan } from "@/modules/billing/plan";
import { createPlatformAlertEmailer, createPlatformAlertStore } from "@/modules/billing/platform-alerts";
import { createRefundStore } from "@/modules/billing/refund";
import { createUsageStore } from "@/modules/billing/usage";
import { serviceHoldStep } from "@/modules/receptionist/service-hold-server";
import { hasBearer } from "@/server/bearer";
import { getConfig } from "@/server/config";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * Billing job: books usage, sends usage alerts, closes periods and bills overage, runs the D4 setup fee refund steps, writes
 * its heartbeat and checks the reconcile job's. POST for our own schedulers (Bearer JOB_RUNNER_SECRET); GET for Vercel Cron
 * (Bearer CRON_SECRET). Emails platform admin alerts still undelivered to PLATFORM_ALERT_EMAIL and hands owner alerts that did not go out over again. Returns counts only (including undelivered_alerts). Without Stripe keys it still books usage and closes periods; it moves no money.
 */
/** The service hold can make several provider calls (Q104). */
export const maxDuration = 300;

async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const service = createServiceClient();
  const env = await getConfig();
  const stripe = await getStripeBilling();
  const result = await runBillingJob({
    usage: createUsageStore(service),
    overage: createOverageStore(service),
    refund: createRefundStore(service),
    lapse: createLapseStore(service),
    lapsedService: createLapsedServiceStore(service),
    serviceHold: serviceHoldStep(service),
    alertStore: createPlatformAlertStore(service),
    heartbeat: createHeartbeatStore(service),
    emailPlatformAlerts: createPlatformAlertEmailer(service, env),
    countUndelivered: () => countUndeliveredAlerts(service),
    stripe: stripe.ok ? stripe.stripe : null,
    getPlan: () => getActivePlan(service),
    notifier: createBillingNotifier(service),
    now: () => new Date(),
  });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  return run(request, serverEnv().JOB_RUNNER_SECRET);
}

export async function GET(request: NextRequest) {
  return run(request, serverEnv().CRON_SECRET);
}
