import { cn } from "@/lib/utils";
import { BillingActions } from "@/components/billing/billing-actions";
import { RefundPanel } from "@/components/billing/refund-panel";
import { UsageMeter } from "@/components/billing/usage-meter";
import {
  CHECKOUT_CANCELED_NOTICE,
  CHECKOUT_SUCCESS_NOTICE,
  NOT_CONNECTED_TEXT,
  planTerms,
  stateCopy,
} from "@/modules/billing/copy";
import type { BillingPageData } from "@/modules/billing/queries";
import type { BillingState } from "@/modules/billing/types";

const TONE: Record<BillingState, string> = {
  none: "border-border",
  incomplete: "border-warning",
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
  });
  const showPlanTerms = data.state === "none";
  return (
    <div className="flex flex-col gap-4">
      {!data.connected && (
        <p className="rounded-lg border border-dashed bg-card p-4 text-sm" data-testid="not-connected">
          {NOT_CONNECTED_TEXT}
        </p>
      )}
      {checkout === "success" && data.state === "none" && <p className="text-sm text-muted-foreground">{CHECKOUT_SUCCESS_NOTICE}</p>}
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
        <BillingActions state={data.state} connected={data.connected} hasCustomer={data.hasCustomer} canSubscribe={data.canSubscribe} />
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
