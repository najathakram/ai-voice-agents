import Link from "next/link";
import { Suspense } from "react";
import { PhoneIncoming } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DispositionBadge, FollowUpBadge, StatusBadge } from "@/components/calls/status-badges";
import { formatDateTime, formatDuration, formatPhone } from "@/lib/format";
import { listCalls } from "@/modules/calls/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Calls" };

type Search = Promise<{ followUp?: string; q?: string; cursor?: string }>;

async function CallsContent({ searchParams }: { searchParams: Search }) {
  const ctx = await requireMembership();
  const sp = await searchParams;
  const followUp = sp.followUp === "needs_action" ? "needs_action" : undefined;
  const q = (sp.q ?? "").slice(0, 30);
  const page = await listCalls(ctx.active.tenantId, { followUp, q, cursor: sp.cursor });
  const tz = ctx.active.tenant.timezone;
  const filtered = Boolean(followUp || q || sp.cursor);
  const baseParams = new URLSearchParams({ ...(followUp ? { followUp } : {}), ...(q ? { q } : {}) });

  return (
    <div className="flex flex-col gap-4">
      <form role="search" className="flex flex-col gap-3 sm:flex-row sm:items-end" action="/calls">
        <div className="flex flex-1 flex-col gap-1.5">
          <label htmlFor="q" className="text-sm font-medium">Search by caller number</label>
          <Input id="q" name="q" defaultValue={q} inputMode="tel" placeholder="e.g. 555 0100" className="h-10 sm:max-w-xs" />
        </div>
        <fieldset className="flex items-center gap-2">
          <legend className="sr-only">Filter</legend>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" name="followUp" value="needs_action" defaultChecked={followUp === "needs_action"} className="size-4 accent-[var(--primary)]" />
            Needs follow-up only
          </label>
        </fieldset>
        <Button type="submit" variant="outline" className="h-10">Apply</Button>
      </form>

      {page.items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed bg-card px-6 py-14 text-center">
          <PhoneIncoming className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium">{filtered ? "No calls match these filters" : "No calls yet"}</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            {filtered
              ? "Try a different number or clear the filter."
              : "Calls the receptionist answers will appear here a few seconds after each call ends."}
          </p>
          {filtered && (
            <Button asChild variant="link"><Link href="/calls">Clear filters</Link></Button>
          )}
        </div>
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-lg border bg-card md:block">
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
                    <TableCell className="font-medium">
                      <Link href={`/calls/${c.id}`} className="after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-ring">
                        {formatPhone(c.callerE164, c.callerWithheld)}
                      </Link>
                    </TableCell>
                    <TableCell className="max-w-[22rem] truncate text-muted-foreground" title={c.summary ?? undefined}>
                      {c.summary ?? "No summary yet"}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        <StatusBadge value={c.status} />
                        <DispositionBadge value={c.disposition} />
                        <FollowUpBadge value={c.followUpStatus} />
                      </div>
                    </TableCell>
                    <TableCell className="tabular text-right">{formatDuration(c.durationSeconds)}</TableCell>
                    <TableCell className="tabular whitespace-nowrap text-muted-foreground">{formatDateTime(c.startedAt ?? c.sortAt, tz)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="flex flex-col gap-2 md:hidden" aria-label="Calls">
            {page.items.map((c) => (
              <li key={c.id}>
                <Link href={`/calls/${c.id}`} className="flex flex-col gap-2 rounded-lg border bg-card p-4 focus-visible:outline-2 focus-visible:outline-ring">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{formatPhone(c.callerE164, c.callerWithheld)}</span>
                    <span className="tabular text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(c.startedAt ?? c.sortAt, tz)}</span>
                  </div>
                  <p className="line-clamp-2 text-sm text-muted-foreground">{c.summary ?? "No summary yet"}</p>
                  <div className="flex flex-wrap gap-1.5">
                    <StatusBadge value={c.status} />
                    <DispositionBadge value={c.disposition} />
                    <FollowUpBadge value={c.followUpStatus} />
                  </div>
                </Link>
              </li>
            ))}
          </ul>

          <nav aria-label="Pagination" className="flex justify-between gap-3">
            {sp.cursor ? (
              <Button asChild variant="outline" className="min-h-10"><Link href={`/calls?${baseParams}`}>Back to newest</Link></Button>
            ) : <span />}
            {page.nextCursor && (
              <Button asChild variant="outline" className="min-h-10">
                <Link href={`/calls?${new URLSearchParams({ ...Object.fromEntries(baseParams), cursor: page.nextCursor })}`}>Older calls</Link>
              </Button>
            )}
          </nav>
        </>
      )}
    </div>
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
