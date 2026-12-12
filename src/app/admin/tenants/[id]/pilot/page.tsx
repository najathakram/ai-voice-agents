import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { AdminFrame } from "@/components/admin/admin-frame";
import { Skeleton } from "@/components/ui/skeleton";
import { timeZoneLabel } from "@/lib/format";
import { requirePlatformAdmin } from "@/modules/platform/context";
import {
  SUPPRESSED_TEXT,
  WINDOW_LABEL,
  formatCell,
  groupMetrics,
  notMeasuredText,
  parseWeekParam,
  weekLabel,
  weekOptions,
} from "@/modules/platform/pilot";
import { loadPilotReview } from "./load";

export const metadata = { title: "Pilot review" };

type Params = Promise<{ id: string }>;
type Search = Promise<{ week?: string | string[] }>;

async function PilotContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  await requirePlatformAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const { week } = await searchParams;
  const wanted = parseWeekParam(Array.isArray(week) ? week[0] : week);

  let answer = await loadPilotReview(id, wanted);
  // A week the database refuses (one in the future) falls back to the last full week instead of an error page.
  if (!answer.ok && answer.code === "invalid" && wanted !== null) answer = await loadPilotReview(id, null);
  if (!answer.ok) notFound();
  const { report } = answer;

  const options = weekOptions(report.week.currentStart);
  const groups = groupMetrics(report.metrics);

  return (
    <AdminFrame>
      <p className="text-sm">
        <Link href={`/admin/tenants/${report.tenant.id}`} className="inline-flex min-h-11 items-center underline underline-offset-4">
          Back to the business
        </Link>
      </p>
      <h1 className="text-2xl font-semibold break-words">Pilot review</h1>
      <p className="mt-1 break-words text-sm text-muted-foreground">
        {report.tenant.name}. {weekLabel(report.week.start, report.week.end)}, {timeZoneLabel(report.tenant.timezone)}.
      </p>

      <nav aria-label="Week" className="mt-4">
        <ul className="flex flex-wrap gap-2">
          {options.map((o) => {
            const current = o.start === report.week.start;
            return (
              <li key={o.start}>
                <Link
                  href={`/admin/tenants/${report.tenant.id}/pilot?week=${o.start}`}
                  aria-current={current ? "page" : undefined}
                  className={`inline-flex min-h-11 items-center rounded-md border px-3 text-sm ${current ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`}
                >
                  {o.label}
                  {o.isCurrent ? " (this week so far)" : ""}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <p className="mt-4 max-w-3xl text-sm text-muted-foreground">
        Counts for the whole business, never per person. A percentage appears only from 20 cases. {SUPPRESSED_TEXT} There are no
        links to calls or customers here.
      </p>

      {groups.map((g) => (
        <section key={g.id} aria-labelledby={`pilot-${g.id}`} className="mt-8" data-testid={`pilot-group-${g.id}`}>
          <h2 id={`pilot-${g.id}`} className="text-lg font-semibold">
            {g.title}
          </h2>
          <p className="text-sm text-muted-foreground">{g.note}</p>
          <div tabIndex={0} role="region" aria-labelledby={`pilot-${g.id}`} className="mt-3 min-w-0 overflow-x-auto rounded-md border bg-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <table className="w-full min-w-[34rem] text-left text-sm">
              <caption className="sr-only">{g.title}</caption>
              <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Measure
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Counted
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Result
                  </th>
                </tr>
              </thead>
              <tbody>
                {g.metrics.map((m) => {
                  const cell = formatCell(m);
                  return (
                    <tr key={m.key} className="border-b last:border-b-0 align-top" data-testid={`pilot-metric-${m.key}`}>
                      <th scope="row" className="px-3 py-3 font-normal">
                        <span className="block font-medium break-words">{m.label}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground break-words">
                          {m.uc}. {m.definition}
                        </span>
                      </th>
                      <td className="px-3 py-3 whitespace-nowrap text-muted-foreground">{WINDOW_LABEL[m.window]}</td>
                      <td className="px-3 py-3 text-right">
                        <span className="font-semibold" data-testid={`pilot-value-${m.key}`}>
                          {cell.text}
                        </span>
                        {cell.detail && <span className="block text-xs text-muted-foreground">{cell.detail}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      <section aria-labelledby="pilot-not-measured" className="mt-8" data-testid="pilot-not-measured">
        <h2 id="pilot-not-measured" className="text-lg font-semibold">
          Not measured yet
        </h2>
        <p className="text-sm text-muted-foreground">These have no source of data yet. Nothing here is estimated.</p>
        <ul className="mt-3 divide-y rounded-md border bg-card text-sm">
          {report.notMeasured.map((n) => (
            <li key={n.key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-3" data-testid={`pilot-not-measured-${n.key}`}>
              <span className="min-w-0 break-words">
                <span className="font-medium">{n.label}</span> <span className="text-xs text-muted-foreground">{n.uc}</span>
              </span>
              <span className="text-muted-foreground">{notMeasuredText(n.needs)}</span>
            </li>
          ))}
        </ul>
      </section>
    </AdminFrame>
  );
}

export default function PilotPage(props: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<Skeleton className="m-8 h-64" aria-busy="true" />}>
      <PilotContent params={props.params} searchParams={props.searchParams} />
    </Suspense>
  );
}
