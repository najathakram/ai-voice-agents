import Link from "next/link";
import { outcomeHref } from "@/modules/calls/outcome-filter";
import type { Last7 } from "@/modules/calls/queries";
import { cn } from "@/lib/utils";

interface Tile {
  key: string;
  count: number;
  label: string;
  /** Present only when the list it opens shows exactly this number (decision S6 section 5). */
  href: string | null;
}

/**
 * The Last 7 days strip at the top of Calls, for owners and managers: five counts and the dates they cover. Counts
 * only, never a percentage. "Answered", "need you" and "done" open the list with the same filter, so the number on
 * the tile is the number of rows there. Jobs and visits have no such list yet, so they are plain numbers, not links.
 */
export function Last7Strip({ data, windowText }: { data: Last7; windowText: string }) {
  const tiles: Tile[] = [
    { key: "answered", count: data.answered, label: "answered", href: outcomeHref("all", "", null, "7d") },
    { key: "needs", count: data.needsYou, label: "need you", href: outcomeHref("needs", "", null, "7d") },
    { key: "done", count: data.done, label: "done", href: outcomeHref("done", "", null, "7d") },
    { key: "jobs", count: data.jobs, label: "jobs from calls", href: null },
    { key: "visits", count: data.visits, label: "confirmed visits", href: null },
  ];
  const body = (t: Tile) => (
    <>
      <span className="tabular text-2xl font-semibold tracking-tight">{t.count}</span>
      <span className="text-sm text-muted-foreground">{t.label}</span>
    </>
  );
  const tileClass = "flex h-full min-h-11 min-w-0 flex-col gap-0.5 rounded-lg border bg-card px-4 py-3";
  return (
    <section aria-labelledby="last7-heading" data-testid="last7-strip" className="flex flex-col gap-3">
      <div>
        <h2 id="last7-heading" className="text-base font-semibold">Last 7 days</h2>
        <p className="text-sm text-muted-foreground">{windowText}</p>
        <p className="text-xs text-muted-foreground">Done includes calls marked as spam.</p>
      </div>
      {/* Six columns: three tiles then two wide ones, so a phone has no orphan; one row of five from lg. */}
      <ul className="grid grid-cols-6 gap-3 lg:grid-cols-5">
        {tiles.map((t, i) => (
          <li key={t.key} className={cn("min-w-0", i < 3 ? "col-span-2" : "col-span-3", "lg:col-span-1")}>
            {t.href ? (
              <Link
                href={t.href}
                data-testid={`last7-${t.key}`}
                className={cn(tileClass, "hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring")}
              >
                {body(t)}
              </Link>
            ) : (
              <div data-testid={`last7-${t.key}`} className={tileClass}>
                {body(t)}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Last7Skeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the last 7 days" className="flex flex-col gap-3">
      <div className="h-10 w-48 animate-pulse rounded-md bg-muted" />
      <div className="grid grid-cols-6 gap-3 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => <div key={i} className={cn("h-[4.5rem] animate-pulse rounded-lg bg-muted lg:col-span-1", i < 3 ? "col-span-2" : "col-span-3")} />)}
      </div>
    </div>
  );
}
