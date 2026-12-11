import { NextResponse, type NextRequest } from "next/server";
import { processInboxBatch } from "@/modules/calls/process";
import { ensureBillingAlertWired } from "@/modules/billing/wire";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";

/**
 * Bounded worker invocation. POST for our own schedulers (Bearer JOB_RUNNER_SECRET);
 * GET for Vercel Cron, which sends `Authorization: Bearer $CRON_SECRET`.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  ensureBillingAlertWired();
  const result = await processInboxBatch({ batch: 25 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  return run(request, serverEnv().JOB_RUNNER_SECRET);
}

export async function GET(request: NextRequest) {
  return run(request, serverEnv().CRON_SECRET);
}
