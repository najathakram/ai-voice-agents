import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { AdminFrame } from "@/components/admin/admin-frame";
import { ConnectAgent } from "@/components/admin/connect-agent";
import { GoLiveList } from "@/components/admin/go-live-list";
import { RefundCard } from "@/components/admin/refund-card";
import { TenantControls } from "@/components/admin/tenant-controls";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { timeZoneLabel } from "@/lib/format";
import { requirePlatformAdmin } from "@/modules/platform/context";
import { STATUS_LABEL, createdLabel, goLiveSteps } from "@/modules/platform/model";
import { loadRefundReview, loadTenant } from "@/modules/platform/queries";
import { windowIsOver } from "@/modules/platform/refund-review";
import { loadConnectState } from "@/modules/receptionist/connect-server";

export const metadata = { title: "Business" };

const NOTICES: Record<string, string> = {
  "invited-sent": "Business created. The owner invitation was emailed.",
  "invited-failed": "Business created. The invitation email did not send. Use Invite the first owner below to try again.",
  "invited-unknown": "Business created. We could not confirm the invitation email went out.",
  "created-no-invite": "Business created, but the owner invitation was not saved. Invite the first owner below.",
};

async function TenantContent({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const tenant = await loadTenant(id);
  if (!tenant) notFound();
  const connectState = await loadConnectState(tenant.id);
  const refund = await loadRefundReview(tenant.id);
  const { notice } = await searchParams;
  const noticeText = notice ? (NOTICES[notice] ?? null) : null;
  const facts: [string, string][] = [
    ["Short name", tenant.slug],
    ["Time zone", timeZoneLabel(tenant.timezone)],
    ["Created", createdLabel(tenant.createdAt, tenant.timezone)],
    ["Active people", String(tenant.activeMembers)],
    ["Owners", String(tenant.activeOwners)],
    ["Open invitations", String(tenant.openInvitations)],
    ["Calls answered, 7 days", String(tenant.answered7d)],
  ];
  const steps = goLiveSteps(tenant, connectState);
  return (
    <AdminFrame>
      <Link href="/admin" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:underline">
        Businesses
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold break-words">{tenant.name}</h1>
        <Badge variant="secondary">{STATUS_LABEL[tenant.status]}</Badge>
      </div>
      {noticeText && (
        <p className="mt-3 rounded-md border bg-card p-3 text-sm" data-testid="admin-notice">
          {noticeText}
        </p>
      )}
      {tenant.status === "onboarding" && <GoLiveList steps={steps} />}
      <section id="phone" className="mt-6 scroll-mt-4">
        <ConnectAgent tenantId={tenant.id} name={tenant.name} state={connectState} />
      </section>
      <section id="owner" className="mt-4 scroll-mt-4">
        <TenantControls
          tenantId={tenant.id}
          name={tenant.name}
          status={tenant.status}
          hasOwner={tenant.activeOwners > 0}
          firstOwnerInvitations={tenant.firstOwnerInvitations}
          stillToDo={tenant.status === "onboarding" ? steps.filter((x) => !x.done).map((x) => x.label) : undefined}
        />
      </section>
      {refund !== "absent" && (
        <div className="mt-6 max-w-xl">
          <RefundCard tenantId={tenant.id} name={tenant.name} timeZone={tenant.timezone} review={refund} windowOver={refund !== null && windowIsOver(refund)} />
        </div>
      )}
      <section aria-labelledby="about" className="mt-6">
        <h2 id="about" className="text-base font-semibold">
          About
        </h2>
        <dl className="mt-3 grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
      <p className="mt-6 text-sm">
        <Link href={`/admin/tenants/${tenant.id}/pilot`} className="inline-flex min-h-11 items-center underline underline-offset-4">
          Pilot review
        </Link>
      </p>
    </AdminFrame>
  );
}

export default function TenantPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ notice?: string }> }) {
  return (
    <Suspense fallback={<Skeleton className="m-8 h-64" aria-busy="true" />}>
      <TenantContent params={props.params} searchParams={props.searchParams} />
    </Suspense>
  );
}
