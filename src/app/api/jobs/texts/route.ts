import { NextResponse, type NextRequest } from "next/server";
import { processCallerTexts } from "@/modules/texts/send";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";

/**
 * Bounded worker for caller texts (confirmation, moved, cancelled). Every text goes through the one gate in
 * `sendText`. POST for our own schedulers (Bearer JOB_RUNNER_SECRET).
 */
export async function POST(request: NextRequest) {
  if (!hasBearer(request.headers, serverEnv().JOB_RUNNER_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await processCallerTexts({ limit: 10 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
