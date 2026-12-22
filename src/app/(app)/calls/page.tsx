import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { Suspense } from "react";
import { PhoneIncoming } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DetailsBadge, DispositionBadge, FollowUpBadge, NeedBadge, StatusBadge, UrgentBadge } from "@/components/calls/status-badges";
import { noSummaryLabel } from "@/components/calls/consent";
import { ExportDialog } from "@/components/calls/export-dialog";
import { Last7Skeleton, Last7Strip } from "@/components/calls/last7-strip";
import { OutcomeChips } from "@/components/calls/outcome-chips";
import { DelayedNote } from "@/components/ops/delayed-note";
import { ScreenRefresh } from "@/components/refresh/screen-refresh";
import { formatClock, formatDateTime, formatDuration, formatPhone, timeAndDuration } from "@/lib/format";
import { listCalls, loadLast7 } from "@/modules/calls/queries";
import { OUTCOME_FILTERS, clockNow, outcomeHelp, outcomeHref, outcomeLabel, parseOutcome, parseSince, windowLine, zoneWords, type OutcomeFilter, type Since } from "@/modules/calls/outcome-filter";
import { parseCallSearch, SEARCH_MAX, SEARCH_TOO_SHORT } from "@/modules/calls/search";
import { needReason } from "@/modules/calls/triage";
import { getTenantStatus } from "@/modules/ops/metrics";
import { detailsStillComing } from "@/modules/ops/thresholds";
import type { CallListItem } from "@/modules/calls/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Calls" };

type Search = Promise<{ outcome?: string; needs?: string; followUp?: string; since?: string; q?: string; cursor?: string }>;

/** What the list shows when it is narrowed to the last 7 days: "answered" when no outcome is chosen. */
function sinceWhat(outcome: OutcomeFilter): string {
  return outcome === "all" ? "answered calls" : `calls under "${outcomeLabel(outcome)}"`;
}

/** The numbers behind the strip. Its own failure never hides the list below it. */
async function Last7Section({ tenantId, timeZone, now }: { tenantId: string; timeZone: string; now: number }) {
  let data;
  try {
    data = await loadLast7(tenantId, now);
  } catch {
    return <p className="text-sm text-muted-foreground">The last 7 days could not be loaded. Reload the page to try again.</p>;
  }
  return <Last7Strip data={data} windowText={windowLine(now, timeZone)} />;
}

function RowFlag({ call }: { call: CallListItem }) {
  const reason = needReason(call);
  if (reason === "urgent") return <UrgentBadge />;
  if (reason !== null) return <NeedBadge transferNotChecked={reason === "transfer_check"} />;
  if (call.followUpStatus === "done") return <FollowUpBadge value="done" />;
  return null;
}

async function CallsContent({ searchParams }: { searchParams: Search }) {
  const ctx = await requireMembership();
  const sp = await searchParams;
  // needs=1 and followUp=needs_action are the old URLs for outcome=needs.
  const outcome = parseOutcome(sp);
  const since: Since | null = parseSince(sp);
  const q = (sp.q ?? "").slice(0, SEARCH_MAX);
  const search = parseCallSearch(q);
  // One clock reading for the strip, the list and the window line, so a link shows the number it was clicked from.
  const now = clockNow();
  const measures = ctx.active.role === "owner" || ctx.active.role === "manager";
  // Too short to search: say so, and do not show the whole list as if it were a result.
  const [page, ops] = await Promise.all([
    search.kind === "short" ? Promise.resolve({ items: [], nextCursor: null }) : listCalls(ctx.active.tenantId, { outcome, since, q, cursor: sp.cursor, now }),
    getTenantStatus(ctx.active.tenantId),
  ]);
  const tz = ctx.active.tenant.timezone;
  const filtered = Boolean(outcome !== "all" || since || q || sp.cursor);
  const baseParams = new URLSearchParams({ ...(outcome !== "all" ? { outcome } : {}), ...(since ? { since } : {}), ...(q ? { q } : {}) });
  const zone = zoneWords(tz);
  const viewLabel = `${since && outcome === "all" ? "Answered calls" : outcomeLabel(outcome)}${since ? ", last 7 days" : ""}${search.kind === "search" ? `, matching "${search.shown}"` : ""}`;
  const exportHref = `/api/exports/calls${baseParams.size ? `?${baseParams}` : ""}`;
  const help = outcomeHelp(outcome);

  return (
    <TenantStamp id={ctx.active.tenantId}>
    <div className="flex flex-col gap-4">
      <ScreenRefresh updatedAt={formatClock(new Date(now).toISOString(), tz)} note={<DelayedNote delayed={ops.delayed} />} />
      {measures && (
        <Suspense fallback={<Last7Skeleton />}>
          <Last7Section tenantId={ctx.active.tenantId} timeZone={tz} now={now} />
        </Suspense>
      )}
      <form role="search" className="flex items-end gap-2" action="/calls">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <label htmlFor="q" className="text-sm font-medium">Name or number</label>
          <Input id="q" name="q" defaultValue={q} placeholder="e.g. Pat or 555 0100" maxLength={SEARCH_MAX} className="h-11 sm:max-w-xs" aria-describedby={search.kind === "short" ? "q-hint" : undefined} />
        </div>
        {outcome !== "all" && <input type="hidden" name="outcome" value={outcome} />}
        {since && <input type="hidden" name="since" value={since} />}
        <Button type="submit" variant="outline" className="min-h-11">Search</Button>
        {measures && search.kind !== "short" && <ExportDialog href={exportHref} viewLabel={viewLabel} zoneLabel={zone} />}
      </form>

      {since && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground" data-testid="since-line">
          <span>Showing {sinceWhat(outcome)} from the last 7 days. {windowLine(now, tz)}</span>
          <Link href={outcomeHref(outcome, q)} className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Show all time
          </Link>
        </p>
      )}

      {search.kind === "short" && (
        <p id="q-hint" className="text-sm text-muted-foreground">{SEARCH_TOO_SHORT}.</p>
      )}
      {search.kind === "search" && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
          <span>
            {page.nextCursor || sp.cursor
              ? `Calls matching "${search.shown}"`
              : `${page.items.length} ${page.items.length === 1 ? "call" : "calls"} matching "${search.shown}"`}
          </span>
          <Link href={outcomeHref(outcome, "", null, since)} className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Clear search
          </Link>
        </p>
      )}

      <div className="flex flex-col gap-2">
        <OutcomeChips chips={OUTCOME_FILTERS.map((f) => ({ value: f.value, label: f.label, href: outcomeHref(f.value, q, null, f.value === "all" ? null : since), active: f.value === outcome && !(since && outcome === "all") }))} />
        {help && <p className="text-sm text-muted-foreground">{help}</p>}
      </div>

      {search.kind === "short" ? null : page.items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed bg-card px-6 py-14 text-center">
          <PhoneIncoming className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium">
            {outcome !== "all"
              ? `No calls under "${outcomeLabel(outcome)}"${q ? " for that search" : ""}`
              : filtered
                ? "No calls match these filters"
                : "No calls yet"}
          </p>
          <p className="max-w-sm text-sm text-muted-foreground">
            {outcome !== "all"
              ? `The "${outcomeLabel(outcome)}" filter is on. Show all calls to see everything.`
              : filtered
                ? "Try a different name or number, or clear the filter."
                : "Calls your virtual receptionist answers will appear here a few seconds after each call ends."}
          </p>
          {filtered && (
            <Button asChild variant="link" className="min-h-11"><Link href="/calls">{outcome !== "all" ? "Show all calls" : "Clear filters"}</Link></Button>
          )}
        </div>
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-lg border bg-card lg:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Caller</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead className="text-right">Duration</TableHead>
                  <TableHead>Time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.items.map((c) => (
                  <TableRow key={c.id} className="relative">
                    <TableCell className="max-w-[16rem] font-medium">
                      <Link href={`/calls/${c.id}`} className="flex flex-col after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-ring">
                        {c.customerName && <span className="truncate" title={c.customerName}>{c.customerName}</span>}
                        <span className={c.customerName ? "text-sm font-normal text-muted-foreground" : undefined}>{formatPhone(c.callerE164, c.callerWithheld)}</span>
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-[22rem] truncate text-muted-foreground" title={c.summary ?? undefined}>
                      {c.summary ?? noSummaryLabel(c.refused)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        <RowFlag call={c} />
                        <StatusBadge value={c.status} />
                        <DetailsBadge pending={detailsStillComing(c, now)} />
                        {needReason(c) !== "transfer_check" && <DispositionBadge value={c.disposition} />}
                      </div>
                    </TableCell>
                    <TableCell className="tabular text-right">{formatDuration(c.durationSeconds)}</TableCell>
                    <TableCell className="tabular whitespace-nowrap text-muted-foreground">{formatDateTime(c.startedAt ?? c.sortAt, tz)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="flex flex-col gap-2 lg:hidden" aria-label="Calls">
            {page.items.map((c) => (
              <li key={c.id}>
                <Link href={`/calls/${c.id}`} className="flex flex-col gap-2 rounded-lg border bg-card p-4 focus-visible:outline-2 focus-visible:outline-ring">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="flex min-w-0 flex-col font-medium">
                      {c.customerName && <span className="truncate">{c.customerName}</span>}
                      <span className={c.customerName ? "text-sm font-normal text-muted-foreground" : undefined}>{formatPhone(c.callerE164, c.callerWithheld)}</span>
                    </span>
                    <span className="tabular text-xs whitespace-nowrap text-muted-foreground">
                      {timeAndDuration(formatDateTime(c.startedAt ?? c.sortAt, tz), c.durationSeconds)}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-sm text-muted-foreground">{c.summary ?? noSummaryLabel(c.refused)}</p>
                  <div className="flex flex-wrap gap-1.5">
                    <RowFlag call={c} />
                    <StatusBadge value={c.status} />
                    <DetailsBadge pending={detailsStillComing(c, now)} />
                    {needReason(c) !== "transfer_check" && <DispositionBadge value={c.disposition} />}
                  </div>
                </Link>
              </li>
            ))}
          </ul>

          <nav aria-label="Pagination" className="flex justify-between gap-3">
            {sp.cursor ? (
              <Button asChild variant="outline" className="min-h-11"><Link href={`/calls?${baseParams}`}>Back to newest</Link></Button>
            ) : <span />}
            {page.nextCursor && (
              <Button asChild variant="outline" className="min-h-11">
                <Link href={`/calls?${new URLSearchParams({ ...Object.fromEntries(baseParams), cursor: page.nextCursor })}`}>Older calls</Link>
              </Button>
            )}
          </nav>
        </>
      )}
    </div>
    </TenantStamp>
  );
}

function CallsSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading calls">
      <Skeleton className="h-10 w-full max-w-md" />
      {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}
    </div>
  );
}

export default function CallsPage({ searchParams }: { searchParams: Search }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Calls</h1>
        <p className="text-sm text-muted-foreground">Calls answered by your virtual receptionist.</p>
      </div>
      <Suspense fallback={<CallsSkeleton />}>
        <CallsContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
