import Link from "next/link";
import { Suspense } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { DispositionBadge, FollowUpBadge, StatusBadge } from "@/components/calls/status-badges";
import { formatDateTime, formatPhone } from "@/lib/format";
import { getOverview } from "@/modules/calls/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Home" };

async function OverviewContent() {
  const ctx = await requireMembership();
  const stats = await getOverview(ctx.active.tenantId);
  const tz = ctx.active.tenant.timezone;

  return (
    <div className="flex flex-col gap-6">
      {stats.needsFollowUp > 0 && (
        <Link
          href="/calls?followUp=needs_action"
          className="flex items-center justify-between gap-4 rounded-lg border border-warning/30 bg-warning-soft px-4 py-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <span>
            <span className="font-semibold text-warning">{stats.needsFollowUp} {stats.needsFollowUp === 1 ? "call needs" : "calls need"} follow-up.</span>{" "}
            Review and call back.
          </span>
          <span aria-hidden="true" className="font-medium">View</span>
        </Link>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle as="h2" className="text-sm leading-normal font-normal text-muted-foreground">Calls handled, last 7 days</CardTitle>
            <p className="tabular text-3xl leading-none font-semibold">{stats.handled7d}</p>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Completed calls answered by your virtual receptionist. Calls you answered yourself are not counted.</CardContent>
        </Card>
        <Link
          href="/calls?followUp=needs_action"
          className="rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <Card className="h-full transition-colors hover:bg-muted/40">
            <CardHeader>
              <CardTitle as="h2" className="text-sm leading-normal font-normal text-muted-foreground">Waiting for follow-up</CardTitle>
              <p className={`tabular text-3xl leading-none font-semibold ${stats.needsFollowUp > 0 ? "text-warning" : ""}`}>{stats.needsFollowUp}</p>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">Calls marked as needing a callback or action.</CardContent>
          </Card>
        </Link>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-baseline justify-between">
          <CardTitle as="h2" className="text-base">Recent calls</CardTitle>
          <Link href="/calls" className="inline-flex min-h-11 items-center text-sm text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">All calls</Link>
        </CardHeader>
        <CardContent>
          {stats.recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">No calls yet. They appear here a few seconds after each call ends.</p>
          ) : (
            <ul className="divide-y">
              {stats.recent.map((c) => (
                <li key={c.id}>
                  <Link href={`/calls/${c.id}`} className="flex flex-col gap-1 py-3 focus-visible:outline-2 focus-visible:outline-ring sm:flex-row sm:items-center sm:justify-between">
                    <span className="min-w-0">
                      <span className="block font-medium">{formatPhone(c.callerE164, c.callerWithheld)}</span>
                      <span className="block truncate text-sm text-muted-foreground">{c.summary ?? "No summary yet"}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <FollowUpBadge value={c.followUpStatus} />
                      <StatusBadge value={c.status} />
                      <DispositionBadge value={c.disposition} />
                      <span className="tabular text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(c.startedAt ?? c.sortAt, tz)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function OverviewPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Home</h1>
      <Suspense fallback={<div className="grid gap-4 sm:grid-cols-2" aria-busy="true" aria-label="Loading overview"><Skeleton className="h-32" /><Skeleton className="h-32" /><Skeleton className="h-48 sm:col-span-2" /></div>}>
        <OverviewContent />
      </Suspense>
    </div>
  );
}
