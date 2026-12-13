"use client";

import { useEffect, useId, useState } from "react";
import { freeTimes } from "@/app/(app)/appointments/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { clockLabel, MOVE_BUTTON_ID, type VisitVM } from "./model";
import { dayOf } from "./range";
import { SCREEN, spanLabel } from "./words";

type Times = { kind: "loading" } | { kind: "error" } | { kind: "ready"; slots: string[]; externalUnavailable: boolean };

/** "Move to another time": a date, the free times of that person and visit type on it, and Move here. Never the only way to move: drag is extra. */
export function MoveDialog({
  visit,
  timeZone,
  busy,
  onMove,
  onClose,
}: {
  visit: VisitVM;
  timeZone: string;
  busy: boolean;
  onMove: (startsAt: string) => void;
  onClose: () => void;
}) {
  const dateId = useId();
  const [day, setDay] = useState(() => dayOf(visit.row.startsAt, timeZone));
  const [times, setTimes] = useState<Times>({ kind: "loading" });
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    freeTimes({ visitId: visit.row.id, staffId: visit.row.staffId, appointmentTypeId: visit.row.appointmentTypeId, day })
      .then((r) => {
        if (live) setTimes(r.ok ? { kind: "ready", slots: r.slots.filter((t) => t !== visit.row.startsAt), externalUnavailable: r.externalUnavailable } : { kind: "error" });
      })
      .catch(() => {
        if (live) setTimes({ kind: "error" });
      });
    return () => {
      live = false;
    };
  }, [visit.row.id, visit.row.staffId, visit.row.appointmentTypeId, visit.row.startsAt, day]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        data-testid="move-dialog"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          document.getElementById(MOVE_BUTTON_ID)?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{SCREEN.moveDialogTitle}</DialogTitle>
          <DialogDescription>{spanLabel(visit.row.startsAt, visit.row.endsAt, timeZone)}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={dateId} className="text-sm font-medium">
            {SCREEN.pickDate}
          </label>
          <Input
            id={dateId}
            type="date"
            value={day}
            className="h-11 sm:max-w-xs"
            onChange={(e) => {
              if (!e.target.value) return;
              setDay(e.target.value);
              setPicked(null);
              setTimes({ kind: "loading" });
            }}
          />
        </div>
        <fieldset className="flex min-h-24 flex-col gap-2" aria-busy={times.kind === "loading"}>
          <legend className="mb-1 text-sm font-medium">{SCREEN.freeTimes}</legend>
          <div aria-live="polite" className="flex flex-col gap-2">
            {times.kind === "loading" && <p className="text-sm text-muted-foreground">{SCREEN.loadingTimes}</p>}
            {times.kind === "error" && <p className="text-sm text-danger">{SCREEN.freeTimesError}</p>}
            {times.kind === "ready" && times.slots.length === 0 && <p className="text-sm text-muted-foreground">{SCREEN.noFreeTimes}</p>}
          </div>
          {times.kind === "ready" && times.slots.length > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {times.slots.map((s) => (
                <label
                  key={s}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring"
                >
                  <input type="radio" name="free-time" value={s} checked={picked === s} onChange={() => setPicked(s)} className="size-4 accent-primary" />
                  <span className="tabular">{clockLabel(s, timeZone)}</span>
                </label>
              ))}
            </div>
          )}
          {times.kind === "ready" && times.externalUnavailable && <p className="text-sm text-muted-foreground">{SCREEN.googleDidNotAnswerSlots}</p>}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" className="min-h-11" onClick={onClose}>
            {SCREEN.cancel}
          </Button>
          {picked === null && (
            <p id={`${dateId}-hint`} className="text-sm text-muted-foreground sm:mr-auto sm:self-center">
              Pick a time first
            </p>
          )}
          <Button className="min-h-11" disabled={picked === null || busy} aria-describedby={picked === null ? `${dateId}-hint` : undefined} onClick={() => picked && onMove(picked)}>
            {SCREEN.moveHere}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
