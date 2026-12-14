import { NextResponse, type NextRequest } from "next/server";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { googleResolver } from "@/modules/scheduling/resolver";
import { runSchedulingJobs } from "@/modules/scheduling/reconcile";
import { hasBearer } from "@/server/bearer";
import { getConfig } from "@/server/config";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * Scheduling clean-up pass: expires stale holds, finishes bookings and moves a request left half done, and settles
 * visits marked "needs checking" once their calendar entry can be found. POST for our own schedulers
 * (Bearer JOB_RUNNER_SECRET); GET for Vercel Cron (Bearer CRON_SECRET). Returns counts only.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const service = createServiceClient();
  const result = await runSchedulingJobs({ service, resolve: googleResolver(service, googleConfigFrom(await getConfig())) });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  return run(request, serverEnv().JOB_RUNNER_SECRET);
}

export async function GET(request: NextRequest) {
  return run(request, serverEnv().CRON_SECRET);
}
