"use client";

import Link from "next/link";
import { CircleAlert, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { dueLabel } from "@/modules/customers/present";
import { StageBadge } from "./stage-badge";
import type { RowVM } from "./model";

export function rowLinkId(id: string): string {
  return `customer-link-${id}`;
}

const DUE_TONE = { overdue: "text-danger", today: "text-warning", later: "text-muted-foreground" } as const;

export function CustomerRow({
  row,
  today,
  selected,
  onSelect,
}: {
  row: RowVM;
  today: string;
  selected: boolean;
  onSelect: (e: React.MouseEvent<HTMLAnchorElement>, row: RowVM) => void;
}) {
  const due = dueLabel(row.nextStepDue, today);
  // A row that needs you says why; the same words are not said again below.
  const dueText = due && due.text !== row.needsWhy ? due : null;
  const noStepText = row.needsWhy !== "No next step yet";
  return (
    <li data-customer-row={row.id} className="relative">
      <div className="pb-2">
        <div
          className={cn(
            "relative flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card p-3 transition-transform duration-100 active:scale-[0.98] motion-reduce:transform-none",
            selected ? "lg:border-primary lg:bg-accent" : "hover:bg-muted/40",
          )}
        >
          <div className="flex min-w-0 items-start justify-between gap-3">
            <Link
              id={rowLinkId(row.id)}
              href={row.href}
              prefetch={false}
              scroll={false}
              aria-current={selected ? "true" : undefined}
              onClick={(e) => onSelect(e, row)}
              className="inline-flex min-h-11 min-w-0 flex-col justify-center font-medium after:absolute after:inset-0 after:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <span className="truncate">{row.title}</span>
              {row.nameKnown ? (
                row.phone && <span className="tabular truncate text-xs font-normal text-muted-foreground">{row.phone}</span>
              ) : (
                <span className="truncate text-xs font-normal text-muted-foreground">Name not known yet</span>
              )}
            </Link>
            {row.stage && <StageBadge stage={row.stage} />}
          </div>
          {row.needs && (
            <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-warning">
              <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0"><span className="sr-only">Needs you: </span>{row.needsWhy ?? "Needs you today"}</span>
            </p>
          )}
          {row.nextStep ? (
            <p className="min-w-0 text-sm break-words">
              <span className="line-clamp-2">{row.nextStep}</span>
              {dueText && <span className={cn("tabular block text-xs", DUE_TONE[dueText.tone])}>{dueText.text}</span>}
            </p>
          ) : (
            row.stage && noStepText && <p className="text-sm text-muted-foreground">No next step</p>
          )}
          {row.stage && (
            <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <User className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{row.owner ? `Looked after by ${row.owner}` : "Nobody yet"}</span>
            </p>
          )}
        </div>
      </div>
    </li>
  );
}
