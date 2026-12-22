import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { ScreenRefresh } from "@/components/refresh/screen-refresh";
import { formatClock } from "@/lib/format";
import { buildDetail, buildRows } from "@/components/customers/build";
import { CustomerDetail } from "@/components/customers/customer-detail";
import { CustomersScreen } from "@/components/customers/customers-screen";
import { FollowMerge } from "@/components/customers/follow-merge";
import { customersHref, parseFilter, type CustomerFilter } from "@/components/customers/href";
import { zoneWords } from "@/modules/calls/outcome-filter";
import { tenantToday } from "@/modules/customers/present";
import { contactLabelsForUser, getCustomerForUser, listCustomersForUser, listMembersForUser } from "@/modules/customers/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Customers" };

type Search = Promise<{ filter?: string | string[]; q?: string | string[]; c?: string | string[]; j?: string | string[] }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

async function Detail({ contactId, jobId, filter, q }: { contactId: string; jobId: string | null; filter: CustomerFilter; q: string }) {
  const ctx = await requireMembership();
  const { tenantId, role, tenant } = ctx.active;
  const detail = await getCustomerForUser(tenantId, contactId);
  if (!detail) {
    return <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">This customer could not be found.</p>;
  }
  if (detail.contact.mergedIntoId) return <FollowMerge href={customersHref({ filter, q, c: detail.contact.mergedIntoId })} />;

  const named: string[] = [];
  for (const e of detail.history) {
    for (const k of ["from_id", "into_id"] as const) {
      const v = e.meta[k];
      if (typeof v === "string") named.push(v);
    }
  }
  const labels = await contactLabelsForUser(tenantId, named);
  const vm = buildDetail(detail, {
    timeZone: tenant.timezone,
    today: tenantToday(tenant.timezone),
    viewerId: ctx.userId,
    viewerRole: role,
    canMerge: role === "owner" || role === "manager",
    jobId,
    contactLabels: labels,
  });
  return <CustomerDetail d={vm} />;
}

function DetailSkeleton() {
  return (
    <div role="group" className="flex flex-col gap-4" aria-busy="true" aria-label="Loading customer">
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-64 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

async function CustomersContent({ searchParams }: { searchParams: Search }) {
  const ctx = await requireMembership();
  const { tenantId, tenant, role } = ctx.active;
  const sp = await searchParams;
  const filter = parseFilter(sp.filter);
  const q = first(sp.q).slice(0, 60);
  const param = first(sp.c);
  const explicitId = UUID.test(param) ? param.toLowerCase() : null;
  const jobParam = first(sp.j);
  // A job only means something next to the customer named in the URL.
  const jobId = explicitId && UUID.test(jobParam) ? jobParam.toLowerCase() : null;
  const today = tenantToday(tenant.timezone);

  const [data, members] = await Promise.all([
    listCustomersForUser(tenantId, { filter, q, today }),
    listMembersForUser(tenantId),
  ]);
  const rows = buildRows(data.items, members, today, { filter, q });
  const selectedId = explicitId ?? rows[0]?.id ?? null;

  return (
    <TenantStamp id={ctx.active.tenantId}>
    <div className="flex flex-col gap-3">
    <ScreenRefresh updatedAt={formatClock(new Date().toISOString(), tenant.timezone)} />
    <CustomersScreen
      filter={filter}
      q={q}
      searching={data.searching}
      needsCount={data.needsCount}
      today={today}
      rows={rows}
      truncated={data.truncated}
      selectedId={selectedId}
      explicit={explicitId !== null}
      canExport={role === "owner" || role === "manager"}
      zoneLabel={zoneWords(tenant.timezone)}
    >
      {selectedId && (
        <Suspense key={selectedId} fallback={<DetailSkeleton />}>
          <Detail contactId={selectedId} jobId={jobId} filter={filter} q={q} />
        </Suspense>
      )}
    </CustomersScreen>
    </div>
    </TenantStamp>
  );
}

function CustomersSkeleton() {
  return (
    <div role="group" className="flex flex-col gap-6" aria-busy="true" aria-label="Loading customers">
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-11 w-72" />
      <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
        <Skeleton className="hidden h-96 w-full lg:block" />
      </div>
    </div>
  );
}

export default function CustomersPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<CustomersSkeleton />}>
      <CustomersContent searchParams={searchParams} />
    </Suspense>
  );
}
