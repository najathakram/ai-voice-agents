import { after, NextResponse, type NextRequest } from "next/server";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";


/**
 * Phonic post-call webhook (Svix-signed). Thin adapter: raw body -> verify -> durable inbox -> ACK.
 * Processing is nudged after the response; the scheduled job runner is the durable fallback.
 */
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const result = await ingestPhonicWebhook(rawBody, request.headers);
  if (result.status === 200 && !result.body.duplicate) {
    after(async () => {
      try {
        await processInboxBatch({ batch: 5 });
      } catch {
        // Durable: the event stays in the inbox and the job runner retries it.
      }
    });
  }
  return NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
}
