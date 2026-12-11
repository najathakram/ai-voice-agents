import { after, NextResponse, type NextRequest } from "next/server";
import { processInboxBatch } from "@/modules/calls/process";
import { ingestTwilioWebhook, precheckTwilioWebhook } from "@/modules/texts/inbound";

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
const headers = { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" };

/**
 * Twilio message status callback (`?d=<table letter><row id>` names the row). Thin adapter: precheck, raw body, verify the
 * signature on the exact URL (query included), persist to the durable inbox, ACK with an EMPTY reply. Unlike a send, a late or
 * repeated status never moves a row backwards: the recorder is monotonic. The processor nudge is best effort; the job runner is
 * the durable fallback.
 */
export async function POST(request: NextRequest) {
  const rejected = precheckTwilioWebhook(request.headers);
  if (rejected) return NextResponse.json({ error: rejected.error }, { status: rejected.status, headers: { "Cache-Control": "no-store" } });

  const rawBody = await request.text();
  const result = await ingestTwilioWebhook({
    kind: "status",
    rawBody,
    headers: request.headers,
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
  });
  if (result.status !== 200) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers: { "Cache-Control": "no-store" } });
  }
  after(async () => {
    try {
      await processInboxBatch({ batch: 5 });
    } catch {
      // Durable: the row stays in the inbox and the job runner retries it.
    }
  });
  return new NextResponse(EMPTY_TWIML, { status: 200, headers });
}
