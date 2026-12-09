import { NextResponse, type NextRequest } from "next/server";
import { processInboxBatch } from "@/modules/calls/process";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";


/** Bounded worker invocation for schedulers (Vercel Cron / pg_cron). Bearer-authenticated. */
export async function POST(request: NextRequest) {
  if (!hasBearer(request.headers, serverEnv().JOB_RUNNER_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await processInboxBatch({ batch: 25 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
