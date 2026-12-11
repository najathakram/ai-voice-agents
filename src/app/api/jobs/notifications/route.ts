import { NextResponse, type NextRequest } from "next/server";
import { deliverNotificationsBatch } from "@/modules/notifications/deliver";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";

/**
 * Bounded delivery worker for owner alerts (email and owner texts). POST for our own schedulers (Bearer
 * JOB_RUNNER_SECRET); GET for Vercel Cron (`Authorization: Bearer $CRON_SECRET`). Same guard as process-inbox.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await deliverNotificationsBatch({ limit: 20 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  return run(request, serverEnv().JOB_RUNNER_SECRET);
}

export async function GET(request: NextRequest) {
  return run(request, serverEnv().CRON_SECRET);
}
