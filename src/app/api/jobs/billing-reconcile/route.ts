import { NextResponse, type NextRequest } from "next/server";
import { countUndeliveredAlerts } from "@/modules/billing/notifier";
import { createPlatformAlertEmailer } from "@/modules/billing/platform-alerts";
import { runBillingReconcile } from "@/modules/billing/reconcile";
import { ensureBillingAlertWired } from "@/modules/billing/wire";
import { hasBearer } from "@/server/bearer";
import { getConfig } from "@/server/config";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

const noStore = { "Cache-Control": "no-store" };

/**
 * Stripe reconcile sweep and its heartbeat. POST for our own schedulers (Bearer JOB_RUNNER_SECRET); GET for Vercel Cron
 * (Bearer CRON_SECRET). Also emails platform admin alerts still undelivered (it raises billing_job_stale). Returns counts only, including billing alerts no one has received yet (-1 if that read failed).
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  }
  ensureBillingAlertWired();
  try {
    // The platform admin mail goes out inside the run, after the sweep has raised its alerts and before they are counted.
    const result = await runBillingReconcile({ emailPlatformAlerts: createPlatformAlertEmailer(createServiceClient(), await getConfig()) });
    const undelivered_alerts = await countUndeliveredAlerts().catch(() => -1);
    return NextResponse.json({ ...result, undelivered_alerts }, { headers: noStore });
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500, headers: noStore });
  }
}

export async function POST(request: NextRequest) {
  return run(request, serverEnv().JOB_RUNNER_SECRET);
}

export async function GET(request: NextRequest) {
  return run(request, serverEnv().CRON_SECRET);
}
