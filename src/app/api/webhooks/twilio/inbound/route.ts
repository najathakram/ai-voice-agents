import { after, NextResponse, type NextRequest } from "next/server";
import { processInboxBatch } from "@/modules/calls/process";
import { ingestTwilioWebhook, precheckTwilioWebhook } from "@/modules/texts/inbound";

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
const headers = { "Content-Type": "text/xml; charset=utf-8", "Cache-Control": "no-store" };

/**
 * Twilio inbound text on a Messaging Service (replies, STOP, START, HELP). Thin adapter: precheck, raw body, verify the
 * signature on the exact URL, persist to the durable inbox, ACK with an EMPTY reply. The app never answers STOP, START or
 * HELP itself: Twilio's Advanced Opt-Out does. The processor nudge after the response is best effort; the job runner is
 * the durable fallback.
 */
export async function POST(request: NextRequest) {
  const rejected = precheckTwilioWebhook(request.headers);
  if (rejected) return NextResponse.json({ error: rejected.error }, { status: rejected.status, headers: { "Cache-Control": "no-store" } });

  const rawBody = await request.text();
  const result = await ingestTwilioWebhook({
    kind: "inbound",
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
