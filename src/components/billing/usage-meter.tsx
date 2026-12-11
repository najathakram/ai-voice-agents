import { cn } from "@/lib/utils";
import {
  alertsLine,
  meterLine,
  minuteDefinition,
  overageLine,
  planTerms,
  resetLine,
  roundingRule,
} from "@/modules/billing/copy";
import type { PlanView, UsageView } from "@/modules/billing/queries";

/**
 * The minutes meter: "{used} of {allowance} minutes used this billing period", the bar, the reset day, and the definition and
 * rounding sentences. The bar is never the only signal: the numbers are always written out, and a full meter says so in words.
 */
export function UsageMeter({ usage, plan, timeZone }: { usage: UsageView; plan: PlanView; timeZone: string }) {
  const over = usage.overageMinutes > 0;
  const overText = overageLine(plan, usage.overageMinutes);
  const alerts = alertsLine(plan.alertThresholds);
  const label = meterLine(usage.usedMinutes, usage.allowanceMinutes);
  return (
    <section aria-labelledby="usage-heading" className="flex flex-col gap-3 rounded-lg border bg-card p-4 md:p-5">
      <h2 id="usage-heading" className="text-base font-semibold">
        Minutes
      </h2>
      <p className="tabular text-lg font-medium" data-testid="usage-line">
        {label}
      </p>
      <div
        role="progressbar"
        aria-label="Minutes used this billing period"
        aria-valuemin={0}
        aria-valuemax={usage.allowanceMinutes}
        aria-valuenow={Math.min(usage.usedMinutes, usage.allowanceMinutes)}
        aria-valuetext={label}
        className="h-3 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className={cn("h-full rounded-full", over || usage.percent >= 100 ? "bg-warning" : "bg-primary")} style={{ width: `${usage.percent}%` }} />
      </div>
      <p className="text-sm text-muted-foreground">{resetLine(usage.periodEnd, timeZone)}</p>
      {overText && <p className="text-sm font-medium text-warning">{overText}</p>}
      <p className="text-sm text-muted-foreground">{planTerms(plan)}</p>
      {alerts && <p className="text-sm text-muted-foreground">{alerts}</p>}
      <p className="text-sm text-muted-foreground">{minuteDefinition()}</p>
      <p className="text-sm text-muted-foreground">{roundingRule(plan.rounding)}</p>
    </section>
  );
}
