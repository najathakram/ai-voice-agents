import { NextResponse, type NextRequest } from "next/server";
import { notConnectedRouting } from "@/integrations/voice-routing/not-connected";
import { runRoutingTick } from "@/modules/pause/routing-job";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * Pause routing tick: reads the provider for every active business, applies only what differs from what the pause
 * rows say, reads again and records what it saw. Counts only in the answer. POST for our own schedulers (Bearer
 * JOB_RUNNER_SECRET); GET for a cron that sends `Authorization: Bearer $CRON_SECRET`. Runs every minute (pg_cron and
 * pg_net, docs/09-operations.md "S6 hosting configuration"). Until S3/S8 build the provider lever the adapter answers
 * "not connected" and nothing is changed anywhere.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const result = await runRoutingTick(createServiceClient(), notConnectedRouting);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: NextRequest) {
  return run(request, serverEnv().JOB_RUNNER_SECRET);
}

export async function GET(request: NextRequest) {
  return run(request, serverEnv().CRON_SECRET);
}
