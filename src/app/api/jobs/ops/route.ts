import { NextResponse, type NextRequest } from "next/server";
import { fetchOpsMetricsService, purgeProcessedInbox, refreshOpsStatus } from "@/modules/ops/metrics";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * Ops job, every minute: recompute the Delayed snapshot once and purge processed inbox rows older than 30 days.
 * POST for our own schedulers (Bearer JOB_RUNNER_SECRET). Counts only.
 * One step failing never hides the other: the next run looks again.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const db = createServiceClient();
    const status = await refreshOpsStatus(db).catch(() => null);
    const purge = await purgeProcessedInbox(db).catch(() => null);
    if (status === null && purge === null) {
      return NextResponse.json({ error: "failed" }, { status: 500, headers: NO_STORE });
    }
    return NextResponse.json({ status, purged: purge?.purged ?? null }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: NextRequest) {
  return run(request, serverEnv().JOB_RUNNER_SECRET);
}

/**
 * GET `?metrics=1` is the metrics JSON for an outside monitor and needs the job secret. Aggregates only, never cached.
 * Any other GET is 405: the job runs by POST.
 */
export async function GET(request: NextRequest) {
  if (request.nextUrl.searchParams.get("metrics") !== "1") return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
  if (!hasBearer(request.headers, serverEnv().JOB_RUNNER_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await fetchOpsMetricsService(createServiceClient()), { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
