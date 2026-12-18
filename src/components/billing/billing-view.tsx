import Link from "next/link";
import { cn } from "@/lib/utils";
import { ScreenRefresh } from "@/components/refresh/screen-refresh";
import { AgreementLine } from "@/components/legal/agreement-line";
import { formatClock } from "@/lib/format";
import { BillingActions } from "@/components/billing/billing-actions";
import { RefundPanel } from "@/components/billing/refund-panel";
import { UsageMeter } from "@/components/billing/usage-meter";
import {
  CHECKOUT_CANCELED_NOTICE,
  CHECKOUT_SUCCESS_NOTICE,
  NEXT_GO_LIVE_TEXT,
  planTerms,
  stateCopy,
} from "@/modules/billing/copy";
import type { BillingPageData } from "@/modules/billing/queries";
import type { BillingState } from "@/modules/billing/types";

const TONE: Record<BillingState, string> = {
  none: "border-border",
  incomplete: "border-warning",
  trial: "border-border",
  active: "border-border",
  collection_paused: "border-warning",
  ending: "border-warning",
  grace: "border-warning",
  lapsed: "border-danger",
};

/** The Billing screen for one owner: the plan state, the buttons, the minutes, and the setup fee refund. */
export function BillingView({
  data,
  timeZone,
  checkout,
  supportContact,
}: {
  data: BillingPageData;
  timeZone: string;
  checkout: "success" | "canceled" | null;
  supportContact: string | null;
}) {
  const copy = stateCopy({
    state: data.state,
    timeZone,
    periodEndIso: data.periodEnd,
    graceEndIso: data.graceEndsAt,
    monthlyCents: data.plan.monthlyCents,
    setupCents: data.plan.setupCents,
    cancelAtPeriodEnd: data.cancelAtPeriodEnd,
  });
  const showPlanTerms = data.state === "none";
  // Back from Checkout before the payment has arrived: no second Subscribe (it would let someone pay twice) and a refresh
  // so the page moves on by itself when the payment lands.
  const confirming = checkout === "success" && data.state === "none";
  return (
    <div className="flex flex-col gap-4">
      {confirming && (
        <>
          <p className="text-sm text-muted-foreground">{CHECKOUT_SUCCESS_NOTICE}</p>
          <ScreenRefresh updatedAt={formatClock(new Date().toISOString(), timeZone)} />
        </>
      )}
      {checkout === "canceled" && <p className="text-sm text-muted-foreground">{CHECKOUT_CANCELED_NOTICE}</p>}
      <section
        aria-labelledby="plan-heading"
        data-billing-state={data.state}
        className={cn("flex flex-col gap-3 rounded-lg border bg-card p-4 md:p-5", TONE[data.state])}
      >
        <h2 id="plan-heading" className="text-base font-semibold">
          {copy.title}
        </h2>
        <p className="text-sm">{copy.body}</p>
        {showPlanTerms && <p className="text-sm text-muted-foreground">{planTerms(data.plan)}</p>}
        {showPlanTerms && !confirming && <AgreementLine />}
        <BillingActions state={data.state} connected={data.connected} hasCustomer={data.hasCustomer} canSubscribe={data.canSubscribe && !confirming} />
        {(data.state === "none" || data.state === "incomplete" || data.state === "lapsed") && (
          <Link href="/setup" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {NEXT_GO_LIVE_TEXT}
          </Link>
        )}
      </section>
      {data.usage && <UsageMeter usage={data.usage} plan={data.plan} timeZone={timeZone} />}
      {data.refund && (
        <RefundPanel
          refund={data.refund}
          timeZone={timeZone}
          cancelAfterRefund={data.plan.cancelAfterRefund}
          supportContact={supportContact}
        />
      )}
    </div>
  );
}
