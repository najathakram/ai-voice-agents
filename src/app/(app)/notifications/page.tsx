import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { NotificationsScreen, type AlertFilter } from "@/components/notifications/notifications-screen";
import { createClient } from "@/lib/supabase/server";
import { listCouldNotDeliver, listNotifications } from "@/modules/notifications/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Alerts" };

type Search = Promise<{ filter?: string }>;

async function AlertsContent({ searchParams }: { searchParams: Search }) {
  const ctx = await requireMembership();
  const sp = await searchParams;
  const filter: AlertFilter = sp.filter === "unread" ? "unread" : "all";
  const isLead = ctx.active.role === "owner" || ctx.active.role === "manager";
  const supabase = await createClient();
  const [page, trouble] = await Promise.all([
    listNotifications(supabase, ctx.active.tenantId, ctx.userId, { unreadOnly: filter === "unread", lead: isLead }),
    isLead ? listCouldNotDeliver(supabase, ctx.active.tenantId, ctx.userId) : Promise.resolve(null),
  ]);
  return (
    <TenantStamp id={ctx.active.tenantId}>
    <NotificationsScreen
      items={page.items}
      truncated={page.truncated}
      trouble={trouble}
      filter={filter}
      timeZone={ctx.active.tenant.timezone}
      nowIso={new Date().toISOString()}
    />
    </TenantStamp>
  );
}

function AlertsSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading alerts">
      <Skeleton className="h-11 w-full max-w-xs" />
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

export default function AlertsPage({ searchParams }: { searchParams: Search }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 tabIndex={-1} data-alerts-heading className="text-2xl font-semibold tracking-tight outline-none">
          Alerts
        </h1>
        <p className="text-sm text-muted-foreground">What needs a look, newest first.{" "}
          <Link href="/settings/notifications" className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Alert settings
          </Link>
        </p>
      </div>
      <Suspense fallback={<AlertsSkeleton />}>
        <AlertsContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
