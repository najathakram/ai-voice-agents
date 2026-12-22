import { refundCopy } from "@/modules/billing/copy";
import type { RefundView } from "@/modules/billing/queries";

/**
 * The setup fee refund panel. The sentence for each state comes from copy.ts (the User cross answer): amounts appear only
 * from "submitted" on, and a refund that waits for a person never promises an amount or a date. Nothing here is a button.
 * No setup fee paid (not_offered) shows nothing at all.
 */
export function RefundPanel({
  refund,
  timeZone,
  cancelAfterRefund,
  supportContact,
}: {
  refund: RefundView;
  timeZone: string;
  cancelAfterRefund: boolean;
  supportContact: string | null;
}) {
  const text = refundCopy({
    state: refund.state,
    timeZone,
    now: new Date(),
    windowEndsAt: refund.windowEndsAt,
    setupFeeCents: refund.setupFeeCents,
    refundCents: refund.refundCents,
    holdReason: refund.holdReason,
    firstCallAt: refund.firstCallAt,
    movedAt: refund.movedAt,
    cancelAfterRefund,
    supportContact,
  });
  if (!text) return null;
  return (
    <section aria-labelledby="refund-heading" className="flex flex-col gap-2 rounded-lg border bg-card p-4 md:p-5" data-refund-state={refund.state}>
      <h2 id="refund-heading" className="text-base font-semibold">
        Setup fee refund
      </h2>
      <p className="text-sm">{text.summary}</p>
      {text.detail && <p className="text-sm text-muted-foreground">{text.detail}</p>}
    </section>
  );
}
