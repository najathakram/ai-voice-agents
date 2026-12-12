import { NextResponse, type NextRequest } from "next/server";
import { createPhonicClient } from "@/integrations/phonic/client";
import { createCopyDeps, phonicAudioSource, runRecordingCopyBatch } from "@/modules/calls/recording-copy";
import { RECORDING_LEASE_SECONDS } from "@/modules/calls/recording-sweep";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * The longest this function may run: 300 s is the Hobby maximum and the Pro default (provider-contracts.md section
 * 14). The queue lease is this plus 30 s (RECORDING_LEASE_SECONDS = 330), and the copy stops 15 s before the function limit (285 s), inside the 330 s lease.
 */
export const maxDuration = 300;
const MAX_DURATION_SECONDS = 300;
/**
 * Keep claiming until this many seconds have passed; the last copy may run on to the 285 s deadline. Short on purpose: the
 * pg_net worker waits for every request of a batch before it sends the next, so a long run here would hold up process-inbox,
 * scheduling and ops (provider-contracts.md section 18). A new run starts every minute.
 */
const LOOP_SECONDS = 45;

/**
 * Copies recordings one at a time for about LOOP_SECONDS (the last copy may run on), or until the queue is empty (lane `job`). POST for our own schedulers (Bearer JOB_RUNNER_SECRET);
 * GET for Vercel Cron (Bearer CRON_SECRET). Returns counts only, never an id or a link.
 */
async function run(request: NextRequest, secret: string | undefined) {
  if (!hasBearer(request.headers, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const db = createServiceClient();
    const deps = createCopyDeps(db, phonicAudioSource(createPhonicClient()));
    const result = await runRecordingCopyBatch(db, deps, { leaseSeconds: RECORDING_LEASE_SECONDS, batch: 1, maxDurationSeconds: MAX_DURATION_SECONDS, loopSeconds: LOOP_SECONDS });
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
