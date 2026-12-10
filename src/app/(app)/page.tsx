import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { CallDetailView } from "@/components/calls/call-detail-view";
import { parseTab } from "@/components/today/href";
import type { QueueItem } from "@/components/today/queue-card";
import { DetailFrame, TodayQueue } from "@/components/today/today-queue";
import { formatDateTime, formatPhone } from "@/lib/format";
import { feedbackForCalls } from "@/modules/calls/feedback-queries";
import { getCall, getToday } from "@/modules/calls/queries";
import { needReason } from "@/modules/calls/triage";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Today" };

type Search = Promise<{ tab?: string | string[]; q?: string | string[]; call?: string | string[] }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

async function TodayDetail({ callId }: { callId: string }) {
  const ctx = await requireMembership();
  const call = await getCall(ctx.active.tenantId, callId);
  if (!call) {
    return (
      <DetailFrame callId={callId}>
        <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">This call could not be found.</p>
      </DetailFrame>
    );
  }
  return (
    <DetailFrame callId={call.id}>
      <CallDetailView call={call} timeZone={ctx.active.tenant.timezone} headingLevel="h2" inToday feedback={(await feedbackForCalls(ctx.active.tenantId, [call.id])).get(call.id)} />
    </DetailFrame>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading call">
      <Skeleton className="h-10 w-64 max-w-full" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

async function TodayContent({ searchParams }: { searchParams: Search }) {
  const ctx = await requireMembership();
  const sp = await searchParams;
  const tab = parseTab(sp.tab);
  const q = first(sp.q).slice(0, 30);
  const callParam = first(sp.call);
  const explicitId = UUID.test(callParam) ? callParam.toLowerCase() : null;

  const data = await getToday(ctx.active.tenantId, { tab, q });
  const tz = ctx.active.tenant.timezone;
  const feedback = await feedbackForCalls(ctx.active.tenantId, data.items.map((c) => c.id));
  const items: QueueItem[] = data.items.map((c) => ({
    id: c.id,
    number: formatPhone(c.callerE164, c.callerWithheld),
    time: formatDateTime(c.startedAt ?? c.sortAt, tz),
    reason: needReason(c),
    summary: c.summary,
    status: c.status,
    disposition: c.disposition,
    followUpStatus: c.followUpStatus,
    feedbackReason: feedback.get(c.id)?.latest ?? null,
  }));
  const selectedId = explicitId ?? items[0]?.id ?? null;
  const shortQuery = q.trim() !== "" && !data.searching;

  return (
    <TodayQueue
      tab={tab}
      q={q}
      searching={data.searching}
      shortQuery={shortQuery}
      needsCount={data.needsCount}
      answered7d={data.answered7d}
      items={items}
      truncated={data.truncated}
      selectedId={selectedId}
      explicit={explicitId !== null}
    >
      {selectedId && (
        <Suspense key={selectedId} fallback={<DetailSkeleton />}>
          <TodayDetail callId={selectedId} />
        </Suspense>
      )}
    </TodayQueue>
  );
}

function TodaySkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading calls">
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-11 w-72" />
      <div className="grid gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 w-full" />)}
        </div>
        <Skeleton className="hidden h-96 w-full lg:block" />
      </div>
    </div>
  );
}

export default function TodayPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<TodaySkeleton />}>
      <TodayContent searchParams={searchParams} />
    </Suspense>
  );
}
