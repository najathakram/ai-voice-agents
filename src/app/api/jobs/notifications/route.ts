import { NextResponse, type NextRequest } from "next/server";
import { deliverNotificationsBatch } from "@/modules/notifications/deliver";
import { hasBearer } from "@/server/bearer";
import { serverEnv } from "@/server/env";

/**
 * Bounded delivery worker for owner alerts (email and owner texts). POST for our own schedulers (Bearer
 * JOB_RUNNER_SECRET). Same guard as process-inbox. 15 a batch: sends run one after another and one can wait 15 seconds, so 15 stay inside the 5-minute lease (20 would fill it).
 */
export async function POST(request: NextRequest) {
  if (!hasBearer(request.headers, serverEnv().JOB_RUNNER_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await deliverNotificationsBatch({ limit: 15 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
