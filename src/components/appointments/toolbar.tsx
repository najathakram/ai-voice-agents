"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { StaffRow } from "@/modules/scheduling/types";
import { NEW_VISIT_BUTTON_ID, staffColorVar } from "./model";
import { rangeLabel, shiftDate, todayIn, type View } from "./range";
import { SCREEN } from "./words";

const VIEWS: ReadonlyArray<{ view: View; label: string }> = [
  { view: "day", label: SCREEN.viewDay! },
  { view: "week", label: SCREEN.viewWeek! },
  { view: "month", label: SCREEN.viewMonth! },
  { view: "list", label: SCREEN.viewList! },
];

const PREVIOUS: Record<View, string> = { day: SCREEN.previousDay!, week: SCREEN.previousWeek!, list: SCREEN.previousWeek!, month: SCREEN.previousMonth! };
const NEXT: Record<View, string> = { day: SCREEN.nextDay!, week: SCREEN.nextWeek!, list: SCREEN.nextWeek!, month: SCREEN.nextMonth! };

export function Toolbar({
  view,
  date,
  timeZone,
  thisYear,
  wide,
  staff,
  hidden,
  onToggleStaff,
  onNavigate,
  onNew,
}: {
  view: View;
  date: string;
  timeZone: string;
  /** The current year, so the range names a year only when it is another one. */
  thisYear: string;
  /** Desktop: the view buttons are shown. Phone: the week strip does the work of Day and Week. */
  wide: boolean;
  staff: StaffRow[];
  /** Person ids the chips have switched off. */
  hidden: ReadonlySet<string>;
  onToggleStaff: (id: string) => void;
  onNavigate: (view: View, date: string) => void;
  onNew: () => void;
}) {
  const shown: View = wide ? view : "week";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="min-h-11" onClick={() => onNavigate(shown, todayIn(timeZone, new Date()))}>
          {SCREEN.today}
        </Button>
        <Button variant="outline" size="icon" className="size-11" aria-label={PREVIOUS[shown]} onClick={() => onNavigate(shown, shiftDate(shown, date, -1))}>
          <ChevronLeft aria-hidden="true" />
        </Button>
        <Button variant="outline" size="icon" className="size-11" aria-label={NEXT[shown]} onClick={() => onNavigate(shown, shiftDate(shown, date, 1))}>
          <ChevronRight aria-hidden="true" />
        </Button>
        <p aria-live="polite" className="tabular flex-1 text-base font-semibold whitespace-nowrap">
          {rangeLabel(shown, date, thisYear)}
        </p>
        {wide && (
          // Same shape as the Needs you / Handled / All control on Today: the chosen view is tinted, so New visit is the only filled button.
          <div role="group" aria-label={SCREEN.views} className="inline-flex rounded-lg border bg-card p-1">
            {VIEWS.map((v) => (
              <button
                key={v.view}
                type="button"
                aria-pressed={v.view === view}
                onClick={() => onNavigate(v.view, date)}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-md px-4 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  v.view === view ? "bg-accent font-semibold text-accent-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {v.label}
              </button>
            ))}
          </div>
        )}
        <Button id={NEW_VISIT_BUTTON_ID} className="ml-2 min-h-11" onClick={onNew}>
          {SCREEN.newVisit}
        </Button>
      </div>
      {staff.length > 1 && (
        <div role="group" aria-label={SCREEN.people} className="flex flex-wrap gap-2">
          {staff.map((s) => {
            const on = !hidden.has(s.id);
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={on}
                onClick={() => onToggleStaff(s.id)}
                className={cn(
                  "inline-flex min-h-11 items-center gap-2 rounded-full border px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none",
                  on ? "bg-card font-medium" : "bg-transparent text-muted-foreground line-through",
                )}
              >
                <span aria-hidden="true" className="size-3 rounded-full" style={{ backgroundColor: staffColorVar(s.color) }} />
                {s.name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
