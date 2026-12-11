import { after, NextResponse, type NextRequest } from "next/server";
import { ingestStripeWebhook, precheckStripeWebhook } from "@/modules/billing/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { ensureBillingAlertWired } from "@/modules/billing/wire";

const noStore = { "Cache-Control": "no-store" };

/**
 * Stripe webhook (test mode until release). Thin adapter: precheck -> raw body -> verify -> durable inbox -> ACK.
 * Processing is nudged after the response; the scheduled job runner and billing-reconcile are the durable fallback.
 */
export async function POST(request: NextRequest) {
  const rejected = precheckStripeWebhook(request.headers);
  if (rejected) return NextResponse.json(rejected.body, { status: rejected.status, headers: noStore });

  const rawBody = await request.text();
  const result = await ingestStripeWebhook(rawBody, request.headers);
  if (result.status === 200 && !result.body.duplicate && !result.body.ignored) {
    after(async () => {
      try {
        ensureBillingAlertWired();
        await processInboxBatch({ batch: 5 });
      } catch {
        // Durable: the event stays in the inbox and the job runner retries it.
      }
    });
  }
  return NextResponse.json(result.body, { status: result.status, headers: noStore });
}
