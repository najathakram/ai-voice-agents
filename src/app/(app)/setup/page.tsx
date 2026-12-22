import Link from "next/link";
import { Check } from "lucide-react";
import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { SETTINGS_PERMISSION_SENTENCE } from "@/components/settings/permission-state";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { loadSetupCalendar, loadSetupData, loadSetupProgress } from "@/modules/setup/load";
import { setupView } from "@/modules/setup/steps";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Set up oiee" };

const LINK = "inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

async function SetupContent() {
  const { active, userId } = await requireMembership();
  // Staff cannot open any step's page, so they get the sentence the settings pages use, not the steps.
  if (active.role === "staff") {
    return (
      <div className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6" data-testid="setup-permission-state">
        <p className="text-sm text-muted-foreground">{SETTINGS_PERMISSION_SENTENCE}</p>
        <Button asChild className="min-h-11">
          <Link href="/">Go to Today</Link>
        </Button>
      </div>
    );
  }
  let data;
  let calendar;
  let progress;
  try {
    data = await loadSetupData(active.tenantId, active.role);
    [calendar, progress] = await Promise.all([loadSetupCalendar(active.tenantId, userId), loadSetupProgress(active.tenantId)]);
  } catch {
    return (
      <div className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6" role="alert">
        <h2 className="text-lg font-semibold">Setup could not load</h2>
        <p className="text-sm text-muted-foreground">Reload the page to try again.</p>
        <a href="/setup" className={LINK}>Try again</a>
      </div>
    );
  }
  const view = setupView({ billingState: data.state, role: active.role, plan: data.plan, firstPaymentRecorded: data.firstPaymentRecorded, calendar, progress });
  const doneCount = view.steps.filter((s) => s.done).length;
  return (
    <TenantStamp id={active.tenantId}>
      <p className="text-sm text-muted-foreground">{view.intro}</p>
      <p className="text-sm font-medium" data-testid="setup-progress">{doneCount} of {view.steps.length} steps done.</p>
      <ol className="flex flex-col gap-4">
        {view.steps.map((step, i) => (
          <li key={step.title} className="flex flex-col gap-2 rounded-lg border bg-card p-4 md:p-5" aria-labelledby={`step-${i}`}>
            <h2 id={`step-${i}`} className="text-base font-semibold">
              Step {i + 1}. {step.title}
              {step.done && (
                <Badge variant="secondary" className="ml-2 align-middle" data-testid={`step-${i}-done`}>
                  <Check aria-hidden="true" /> Done
                </Badge>
              )}
            </h2>
            <p className="text-sm">{step.body}</p>
            {step.agreement && (
              <p className="text-sm text-muted-foreground">
                By continuing you agree to the{" "}
                <a href="https://oiee.io/terms" className="underline underline-offset-4">Terms</a> and{" "}
                <a href="https://oiee.io/privacy" className="underline underline-offset-4">Privacy Policy</a>.
              </p>
            )}
            {step.connect && (
              <form method="post" action="/api/integrations/google/start">
                <input type="hidden" name="tenantId" value={active.tenantId} />
                <input type="hidden" name="staffId" value={step.connect.staffId} />
                <Button type="submit" className="min-h-11">{step.connect.label}</Button>
              </form>
            )}
            {step.links.length > 0 && (
              <div className="flex flex-wrap gap-x-5">
                {step.links.map((l) => (
                  <Link key={l.href} href={l.href} className={LINK}>
                    {l.label}
                  </Link>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
    </TenantStamp>
  );
}

export default function SetupPage() {
  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="setup-page">
      <h1 className="text-2xl font-semibold tracking-tight">Set up oiee</h1>
      <Suspense fallback={<Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading setup" />}>
        <SetupContent />
      </Suspense>
    </div>
  );
}
