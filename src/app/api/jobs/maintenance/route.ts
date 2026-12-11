import { NextResponse, type NextRequest } from "next/server";
import { sweepStaleRecordings } from "@/modules/calls/recording-sweep";
import { purgeUsageSignals } from "@/modules/measurement/maintenance";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * Housekeeping: removes usage signals older than 180 days and settles recordings still pending after 26 hours. POST for our own schedulers (Bearer JOB_RUNNER_SECRET);
 * GET for Vercel Cron (Bearer CRON_SECRET). Returns counts only.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const db = createServiceClient();
    const result = await purgeUsageSignals(db);
    // A failed sweep must not hide the purge result; the next run looks again.
    const recordings = await sweepStaleRecordings(db).catch(() => null);
    return NextResponse.json({ ...result, recordings }, { headers: { "Cache-Control": "no-store" } });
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
