import { NextResponse, type NextRequest } from "next/server";
import { createResendEmail } from "@/integrations/email/resend";
import { getStripeBilling } from "@/integrations/stripe/client";
import { createHeartbeatStore, createLapseStore, runBillingJob } from "@/modules/billing/job";
import { countUndeliveredAlerts, createBillingNotifier } from "@/modules/billing/notifier";
import { createOverageStore } from "@/modules/billing/overage";
import { getActivePlan } from "@/modules/billing/plan";
import { createPlatformAlertStore, runPlatformAlertEmails } from "@/modules/billing/platform-alerts";
import { createRefundStore } from "@/modules/billing/refund";
import { createUsageStore } from "@/modules/billing/usage";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * Billing job: books usage, sends usage alerts, closes periods and bills overage, runs the D4 setup fee refund steps, writes
 * its heartbeat and checks the reconcile job's. POST for our own schedulers (Bearer JOB_RUNNER_SECRET); GET for Vercel Cron
 * (Bearer CRON_SECRET). Emails platform admin alerts still undelivered to PLATFORM_ALERT_EMAIL. Returns counts only (including undelivered_alerts). Without Stripe keys it still books usage and closes periods; it moves no money.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const service = createServiceClient();
  const env = serverEnv();
  const stripe = getStripeBilling();
  const result = await runBillingJob({
    usage: createUsageStore(service),
    overage: createOverageStore(service),
    refund: createRefundStore(service),
    lapse: createLapseStore(service),
    heartbeat: createHeartbeatStore(service),
    emailPlatformAlerts: () =>
      runPlatformAlertEmails({
        store: createPlatformAlertStore(service),
        email: createResendEmail({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM }),
        to: env.PLATFORM_ALERT_EMAIL,
      }),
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
