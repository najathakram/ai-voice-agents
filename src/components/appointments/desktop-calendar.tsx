"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import FullCalendar, { useCalendarController } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import listPlugin from "@fullcalendar/react/list";
import classicTheme from "@fullcalendar/react/themes/classic";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/classic/theme.css";
import "@fullcalendar/react/themes/classic/palette.css";
import { cn } from "@/lib/utils";
import { clockLabel, eventButtonId, FC_VIEW, type VisitVM } from "./model";
import type { View } from "./range";
import { FOCUS_RING, StatusIcon, surfaceFor } from "./visit-style";
import { SCREEN } from "./words";

const PLUGINS = [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin, classicTheme];

/**
 * The calendar scrolls inside its own box, and that box holds buttons but no tab stop of its own, so a keyboard could not scroll
 * it. One named region wraps the whole calendar (outside FullCalendar's table, so the table keeps only rows) and is the one tab
 * stop; the arrow, page, Home and End keys then scroll the calendar's own scrolling box.
 */
export const CALENDAR_REGION_LABEL = "Calendar";
function scrollerIn(root: HTMLElement): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}
function scrollKey(e: KeyboardEvent<HTMLElement>) {
  if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
  const box = scrollerIn(e.currentTarget);
  if (!box) return;
  const page = box.clientHeight * 0.9;
  const to: Record<string, number> = { ArrowDown: box.scrollTop + 48, ArrowUp: box.scrollTop - 48, PageDown: box.scrollTop + page, PageUp: box.scrollTop - page, Home: 0, End: box.scrollHeight };
  if (!(e.key in to)) return;
  e.preventDefault();
  box.scrollTop = to[e.key] ?? box.scrollTop;
}

/**
 * FullCalendar (v7, MIT) in the business time zone. Each event is a real button named by its accessible name; the
 * calendar's own event element is not focusable, so there is one tab stop per visit. Drag moves a visit in Day and
 * Week only, never resizes, and only visits `present()` calls movable.
 */
export default function DesktopCalendar({
  visits,
  view,
  date,
  timeZone,
  busy,
  frozen,
  onOpen,
  onDrop,
}: {
  visits: VisitVM[];
  view: View;
  date: string;
  timeZone: string;
  busy: ReadonlySet<string>;
  /** The screen is waiting for fresh data: no drag, or it would send the old start time. Applied by eventAllow, so the events themselves are not rebuilt. */
  frozen: boolean;
  onOpen: (v: VisitVM, openerId: string) => void;
  onDrop: (v: VisitVM, startsAt: string) => Promise<boolean>;
}) {
  const controller = useCalendarController();
  const byId = useMemo(() => new Map(visits.map((v) => [v.row.id, v])), [visits]);
  const events = useMemo(
    () =>
      visits.map((v) => ({
        id: v.row.id,
        title: v.name,
        start: v.row.startsAt,
        end: v.row.endsAt,
        // Per event: an event's own flag overrides the calendar-wide `editable`. Only in Day and Week.
        startEditable: v.p.movable && (view === "day" || view === "week"),
        durationEditable: false,
      })),
    [visits, view],
  );

  // A drag ends with a click on the button under the pointer: ignore that one.
  const dragged = useRef(false);

  const fcView = FC_VIEW[view];
  const [initial] = useState(() => ({ fcView, date }));
  useEffect(() => {
    if (!controller.view) return;
    if (controller.view.type !== fcView) controller.changeView(fcView);
    controller.gotoDate(date);
  }, [controller, fcView, date]);

  const eventContent = useMemo(
    () =>
      function content(info: { event: { id: string }; view: { type: string }; isMirror: boolean }) {
        const v = byId.get(info.event.id);
        if (!v) return true;
        const s = surfaceFor(v.p, v.staffColor);
        const compact = info.view.type === "dayGridMonth";
        const moving = busy.has(v.row.id);
        // Week columns are narrow: the time, a status icon and the customer's name, cut off with an ellipsis. The full status is in the accessible name.
        const week = info.view.type === "timeGridWeek";
        return (
          <button
            id={info.isMirror ? undefined : eventButtonId(v.row.id)}
            type="button"
            aria-label={v.name}
            title={week ? v.name : undefined}
            aria-busy={moving || undefined}
            data-visit-id={v.row.id}
            onClick={() => {
              if (dragged.current) return;
              onOpen(v, eventButtonId(v.row.id));
            }}
            className={cn("flex h-full w-full min-w-0 gap-1 overflow-hidden rounded-md px-1.5 py-0.5 text-left text-xs", compact ? "items-center" : "flex-col items-start", s.className, FOCUS_RING)}
            style={s.style}
          >
            {week ? (
              <span className="flex w-full min-w-0 items-center gap-1">
                <StatusIcon p={v.p} />
                <span className="tabular shrink-0 font-medium">{clockLabel(v.row.startsAt, timeZone)}</span>
                <span dir="auto" className="truncate">{v.customerName ?? SCREEN.customerNotNamed}</span>
                {moving && <span>{SCREEN.moving}…</span>}
              </span>
            ) : compact ? (
              <>
                <StatusIcon p={v.p} />
                <span className="truncate">
                  <span className="tabular">{clockLabel(v.row.startsAt, timeZone)}</span> <span dir="auto">{v.customerName ?? SCREEN.customerNotNamed}</span>
                </span>
              </>
            ) : (
              <>
                <span className="tabular font-medium">{clockLabel(v.row.startsAt, timeZone)}</span>
                <span dir="auto" className="w-full truncate">{v.customerName ?? SCREEN.customerNotNamed}</span>
                <span className="flex w-full items-center gap-1">
                  <StatusIcon p={v.p} />
                  <span className="truncate font-medium">{moving ? SCREEN.moving : v.p.label}</span>
                </span>
                {v.p.line && !moving && <span className="w-full truncate text-muted-foreground">{v.p.line}</span>}
              </>
            )}
          </button>
        );
      },
    [byId, busy, onOpen, timeZone],
  );

  return (
    <div
      role="region"
      aria-label={CALENDAR_REGION_LABEL}
      tabIndex={0}
      onKeyDown={scrollKey}
      className="rounded-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <FullCalendar
        controller={controller}
        plugins={PLUGINS}
        timeZone={timeZone}
        initialView={initial.fcView}
        initialDate={initial.date}
        headerToolbar={false}
        events={events}
        eventContent={eventContent}
        eventClass="bg-transparent! border-0! shadow-none! p-0!"
        eventInteractive={false}
        editable={view === "day" || view === "week"}
        eventAllow={() => !frozen}
        eventDurationEditable={false}
        eventResizableFromStart={false}
        allDaySlot={false}
        nowIndicator
        slotDuration="00:30:00"
        snapDuration="00:15:00"
        scrollTime="07:00:00"
        height="max(30rem, calc(100svh - 18rem))"
        eventDragStart={() => {
          dragged.current = true;
        }}
        eventDragStop={() => {
          window.setTimeout(() => {
            dragged.current = false;
          }, 100);
        }}
        eventDrop={async (info) => {
          const v = byId.get(info.event.id);
          const start = info.event.start;
          if (!v || !start) {
            info.revert();
            return;
          }
          const ok = await onDrop(v, start.toISOString());
          if (!ok) info.revert();
        }}
      />
    </div>
  );
}
