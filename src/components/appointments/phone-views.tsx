"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { clockLabel, eventButtonId, weekDays, type VisitVM } from "./model";
import { surfaceFor, StatusIcon, FOCUS_RING } from "./visit-style";
import { EMPTY, SCREEN, spanLabel, visitCountLabel } from "./words";

const dayName = (date: string): string => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(new Date(`${date}T00:00:00Z`));
const dayNumber = (date: string): string => String(Number(date.slice(8, 10)));

/** Seven day buttons (44 px), the selected one pressed; a dot says the day has visits and the hidden text says how many. */
export function WeekStrip({
  date,
  today,
  counts,
  onPick,
}: {
  date: string;
  today: string;
  counts: ReadonlyMap<string, number>;
  onPick: (day: string) => void;
}) {
  return (
    <div data-testid="week-strip" role="group" aria-label={SCREEN.weekStrip} className="grid grid-cols-7 gap-1">
      {weekDays(date).map((d) => {
        const n = counts.get(d) ?? 0;
        const selected = d === date;
        return (
          <button
            key={d}
            type="button"
            aria-pressed={selected}
            onClick={() => onPick(d)}
            className={cn(
              "flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-lg border text-xs motion-reduce:transition-none",
              FOCUS_RING,
              selected ? "border-primary bg-primary text-primary-foreground" : "bg-card",
              d === today && !selected && "border-primary",
            )}
          >
            <span aria-hidden="true">{dayName(d)}</span>
            <span aria-hidden="true" className="tabular text-base font-semibold">
              {dayNumber(d)}
            </span>
            <span aria-hidden="true" className={cn("size-1.5 rounded-full", n > 0 ? (selected ? "bg-primary-foreground" : "bg-primary") : "bg-transparent")} />
            <span className="sr-only">{`${dayName(d)} ${dayNumber(d)}, ${visitCountLabel(n)}`}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The selected day as our own list (no calendar library on a phone). */
export function DayAgenda({
  visits,
  timeZone,
  emptyText,
  onOpen,
}: {
  visits: VisitVM[];
  timeZone: string;
  emptyText: string;
  onOpen: (v: VisitVM, openerId: string) => void;
}) {
  return (
    <div data-testid="day-agenda" role="region" aria-label={SCREEN.agenda}>
      {visits.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-card px-4 py-8 text-center text-sm text-muted-foreground">{emptyText || EMPTY.day}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {visits.map((v) => {
            const s = surfaceFor(v.p, v.staffColor);
            const id = eventButtonId(v.row.id);
            return (
              <li key={v.row.id}>
                <button
                  id={id}
                  type="button"
                  aria-label={v.name}
                  onClick={() => onOpen(v, id)}
                  className={cn("flex min-h-14 w-full flex-col gap-0.5 rounded-lg px-3 py-2 text-left text-sm", s.className, FOCUS_RING)}
                  style={s.style}
                >
                  <span className="tabular font-medium">{spanLabel(v.row.startsAt, v.row.endsAt, timeZone).split(", ").slice(2).join(", ") || clockLabel(v.row.startsAt, timeZone)}</span>
                  <span>
                    {v.customerName ?? SCREEN.customerNotNamed} <span className="text-muted-foreground">{v.typeName}</span>
                  </span>
                  <span className="flex items-center gap-1.5 text-xs">
                    <StatusIcon p={v.p} />
                    <span className="font-medium">{v.p.label}</span>
                    {v.p.line && <span className="text-muted-foreground">{v.p.line}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function NeedsALookToggle({ label, open, controls, onToggle }: { label: string; open: boolean; controls: string; onToggle: () => void }) {
  return (
    <Button variant="outline" className="min-h-11 w-full justify-between" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      {label}
    </Button>
  );
}
