import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { BillingView } from "@/components/billing/billing-view";
import { LOAD_ERROR_TEXT } from "@/modules/billing/copy";
import { loadBillingPage, type BillingPageData } from "@/modules/billing/queries";
import { roleAllows } from "@/modules/tenancy/model";
import { requireMembership } from "@/modules/tenancy/context";
import { CONTACT_EMAIL } from "@/lib/site";

export const metadata = { title: "Billing" };

type Search = Promise<{ checkout?: string }>;

async function BillingContent({ searchParams }: { searchParams: Search }) {
  const ctx = await requireMembership();
  // Owner only. A manager or staff member gets the same page as one that does not exist, never a control that refuses.
  if (!roleAllows(ctx.active.role, ["owner"])) notFound();
  const sp = await searchParams;
  const checkout = sp.checkout === "success" || sp.checkout === "canceled" ? sp.checkout : null;

  let data: BillingPageData | null = null;
  try {
    data = await loadBillingPage(ctx.active.tenantId);
  } catch {
    data = null;
  }
  if (!data) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6" role="alert">
        <h2 className="text-lg font-semibold">Billing could not load</h2>
        <p className="text-sm text-muted-foreground">{LOAD_ERROR_TEXT}</p>
        <a href="/billing" className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          Try again
        </a>
      </div>
    );
  }
  return (
    <TenantStamp id={ctx.active.tenantId}>
      <BillingView data={data} timeZone={ctx.active.tenant.timezone} checkout={checkout} supportContact={CONTACT_EMAIL} />
    </TenantStamp>
  );
}

function BillingSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading billing">
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

export default function BillingPage({ searchParams }: { searchParams: Search }) {
  return (
    <div className="flex flex-col gap-6" data-testid="billing-page">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Billing</h1>
        <p className="text-sm text-muted-foreground">Your plan, your minutes and your setup fee refund.</p>
      </div>
      <Suspense fallback={<BillingSkeleton />}>
        <BillingContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
