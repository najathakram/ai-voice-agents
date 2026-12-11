import { NextResponse, type NextRequest } from "next/server";
import { createPhonicClient } from "@/integrations/phonic/client";
import { runReconcile, supabaseReconcileStore } from "@/modules/calls/reconcile";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

export const maxDuration = 60;

/**
 * Phonic reconciliation pass (ADR-005): finds conversations the webhook never delivered and queues them. POST for our
 * own schedulers (Bearer JOB_RUNNER_SECRET); GET for Vercel Cron (Bearer CRON_SECRET). Returns counts only.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await runReconcile({ store: supabaseReconcileStore(createServiceClient()), phonic: createPhonicClient({ timeoutMs: 8000 }) });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  return run(request, serverEnv().JOB_RUNNER_SECRET);
}

export async function GET(request: NextRequest) {
  return run(request, serverEnv().CRON_SECRET);
}
