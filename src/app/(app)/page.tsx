import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { CallDetailView } from "@/components/calls/call-detail-view";
import { parseTab, todayHref } from "@/components/today/href";
import { todayState } from "@/components/today/live";
import type { QueueItem } from "@/components/today/queue-card";
import { DetailFrame, TodayQueue } from "@/components/today/today-queue";
import type { OtherCall } from "@/components/today/other-calls";
import { DelayedNote } from "@/components/ops/delayed-note";
import { ScreenRefresh } from "@/components/refresh/screen-refresh";
import { PauseBanner } from "@/components/today/pause-banner";
import { ContinueSetup } from "@/components/today/continue-setup";
import { formatClock, formatDateTime, formatPhone } from "@/lib/format";
import { readServiceState } from "@/modules/billing/service-state";
import { type CallbackRequest, groupByCaller, mostUrgentReason, shownCallback, urgentFirst } from "@/modules/calls/group";
import { feedbackForCalls } from "@/modules/calls/feedback-queries";
import { getCall, getToday } from "@/modules/calls/queries";
import { NEED_REASON_LABEL, needReason } from "@/modules/calls/triage";
import { getTenantStatus } from "@/modules/ops/metrics";
import { detailsStillComing } from "@/modules/ops/thresholds";
import { requireMembership } from "@/modules/tenancy/context";
import { createServiceClient } from "@/server/supabase-admin";

export const metadata = { title: "Today" };

type Search = Promise<{ tab?: string | string[]; q?: string | string[]; call?: string | string[]; pane?: string | string[] }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

/** `callback` is the caller's request as their card has it; left out when no card holds this call. */
async function TodayDetail({ callId, others, callback }: { callId: string; others: OtherCall[]; callback?: CallbackRequest | null }) {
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
      <CallDetailView call={callback === undefined ? call : { ...call, callback }} timeZone={ctx.active.tenant.timezone} headingLevel="h2" inToday feedback={(await feedbackForCalls(ctx.active.tenantId, [call.id])).get(call.id)} others={others} />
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
  // The call the pane was showing when the page was last chosen: it stays until the person picks another, even when
  // a newer call has arrived on top or this one has left the list (R1).
  const paneParam = first(sp.pane);
  const pinnedId = explicitId === null && UUID.test(paneParam) ? paneParam.toLowerCase() : null;

  const [data, ops, service] = await Promise.all([
    getToday(ctx.active.tenantId, { tab, q }),
    getTenantStatus(ctx.active.tenantId),
    // Service client: a manager cannot read billing rows. The tenant id is the signed-in membership's.
    readServiceState(createServiceClient(), ctx.active.tenantId),
  ]);
  const tz = ctx.active.tenant.timezone;
  const feedback = await feedbackForCalls(ctx.active.tenantId, data.items.map((c) => c.id));
  // The needs list is fetched urgent-first so none is cut off; time order is restored before the calls are grouped by caller.
  const rows = data.items.map((c) => ({ ...c, reason: needReason(c) })).sort((x, y) => (x.sortAt < y.sortAt ? 1 : x.sortAt > y.sortAt ? -1 : x.id < y.id ? 1 : -1));
  const groups = groupByCaller(rows);
  // The caller's latest call-back request among the calls that still need a person (the newest call when none do).
  // The card and the pane dial the same number.
  const callbackOf = (g: typeof rows) => {
    const open = g.filter((c) => c.reason !== null);
    return (open.length > 0 ? open : g.slice(0, 1)).find((c) => c.callback)?.callback ?? null;
  };
  const items: QueueItem[] = urgentFirst(groups.map((g) => {
    const newest = g[0]!;
    const open = g.filter((c) => c.reason !== null);
    const reason = mostUrgentReason(open.map((c) => c.reason));
    const urgent = open.find((c) => c.reason === reason) ?? newest;
    const asked = shownCallback(callbackOf(g), newest.callerE164);
    const dial = asked?.number ?? (newest.callerWithheld ? null : newest.callerE164);
    return {
      id: newest.id,
      ids: g.map((c) => c.id),
      open: open.map((c) => ({ id: c.id, followUpStatus: c.followUpStatus })),
      telHref: dial ? `tel:${dial}` : null,
      callBack: asked && { number: asked.number ? formatPhone(asked.number) : null, bestTime: asked.bestTime, withheld: newest.callerWithheld },
      name: newest.customerName ?? null,
      number: formatPhone(newest.callerE164, newest.callerWithheld),
      time: formatDateTime(newest.startedAt ?? newest.sortAt, tz),
      reason,
      summary: newest.summary,
      refused: newest.refused,
      callCount: g.length,
      status: newest.status,
      disposition: newest.disposition,
      followUpStatus: newest.followUpStatus,
      detailsPending: detailsStillComing(newest, new Date().getTime()),
      feedbackReason: feedback.get(urgent.id)?.latest ?? null,
    };
  }));
  const selectedId = explicitId ?? pinnedId ?? items[0]?.id ?? null;
  const shortQuery = q.trim() !== "" && !data.searching;
  // The caller's other open calls, listed in the pane next to the call it shows.
  const selectedGroup = groups.find((g) => g.some((c) => c.id === selectedId)) ?? [];
  const others: OtherCall[] = selectedGroup
    .filter((c) => c.id !== selectedId && c.reason !== null)
    .map((c) => ({
      id: c.id,
      time: formatDateTime(c.startedAt ?? c.sortAt, tz),
      note: NEED_REASON_LABEL[c.reason!],
      reason: c.reason!,
      clock: formatClock(c.startedAt ?? c.sortAt, tz),
      href: todayHref({ tab, q, call: c.id }),
    }));

  return (
    <TenantStamp id={ctx.active.tenantId}>
    <div className="flex flex-col gap-6">
      <ContinueSetup role={ctx.active.role} status={ctx.active.tenant.status} />
      <Suspense fallback={null}>
        <PauseBanner tenantId={ctx.active.tenantId} role={ctx.active.role} />
      </Suspense>
      <TodayQueue
        tab={tab}
        q={q}
        searching={data.searching}
        shortQuery={shortQuery}
        needsCount={data.needsCallers}
        updated={<ScreenRefresh updatedAt={formatClock(new Date().toISOString(), tz)} note={<DelayedNote delayed={ops.delayed} />} />}
        answered7d={data.answered7d}
        state={todayState(ctx.active.tenant.status, data.answered7d, service)}
        anyCalls={data.anyCalls}
        items={items}
        truncated={data.truncated}
        selectedId={selectedId}
        explicit={explicitId !== null}
        pinned={pinnedId !== null}
      >
        {selectedId && (
          <Suspense key={selectedId} fallback={<DetailSkeleton />}>
            <TodayDetail callId={selectedId} others={others} callback={selectedGroup.length > 0 ? callbackOf(selectedGroup) : undefined} />
          </Suspense>
        )}
      </TodayQueue>
    </div>
    </TenantStamp>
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
