"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addClosedDate, countBookedVisits, removeClosedDate } from "@/modules/scheduling/actions";
import type { ClosedDateRow } from "@/modules/scheduling/types";
import { Field, describedBy } from "./fields";
import { CLOSED_REASON_MAX, SETTINGS_SAVED, bookedVisitsNote, closedDayProblem, closedDaysNow, dayLabel, dayViewHref, settingsMessage } from "./model";
import type { ToastHost } from "./toast-host";

/** Days the business is closed (holidays, a week off). The receptionist offers no time on these days. */
export function ClosedDaysSection({ closedDates, today, show }: { closedDates: ClosedDateRow[]; today: string; show: ToastHost["show"] }) {
  const ids = useId();
  const tenantId = useTenantStamp();
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  // Visits still booked on the day that was just closed: the closing does not move them, so the screen says so (Q67).
  const [stillBooked, setStillBooked] = useState<{ day: string; count: number } | null>(null);
  // Days removed or undone here, until the refreshed list stops containing them: a re-add must not see the stale row.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const mark = (d: string, on: boolean) => setGone((g) => { const n = new Set(g); if (on) n.add(d); else n.delete(d); return n; });
  const live = [...gone].filter((d) => closedDates.some((c) => c.day === d));
  if (live.length !== gone.size) setGone(new Set(live));

  // The note belongs to a day that is closed right now: undo or remove ends it, a late count waits for the list.
  const note = stillBooked && !gone.has(stillBooked.day) && closedDates.some((c) => c.day === stillBooked.day) ? stillBooked : null;

  const upcoming = closedDates.filter((c) => c.day >= today);
  const pastCount = closedDates.length - upcoming.length;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (adding) return;
    const found = closedDayProblem(day, reason, closedDaysNow(closedDates.map((c) => c.day), gone), today);
    if (found) {
      setProblem(found);
      document.getElementById(`${ids}-day`)?.focus();
      return;
    }
    setAdding(true);
    setProblem(null);
    setStillBooked(null);
    const added = day;
    const label = dayLabel(added);
    const text = reason.trim();
    try {
      const r = await addClosedDate({ tenantId, day: added, reason: text || null });
      if (!r.ok) {
        setProblem(settingsMessage(r.code));
        return;
      }
      mark(added, false);
      setDay("");
      setReason("");
      // Advisory only: it must never delay the "closed" message or turn a saved day into a failure.
      countBookedVisits({ day: added })
        .then((booked) => {
          if (booked.ok && booked.count > 0) setStillBooked({ day: added, count: booked.count });
        })
        .catch(() => {});
      show(SETTINGS_SAVED.closedAdded(label), {
        undo: async () => {
          mark(added, true);
          const back = await removeClosedDate({ tenantId, day: added }).catch(() => ({ ok: false as const, code: "failed" as const }));
          if (!back.ok) mark(added, false);
          show(back.ok ? SETTINGS_SAVED.undone : settingsMessage(back.code), { failure: !back.ok });
        },
      });
    } catch {
      setProblem(settingsMessage("failed"));
    } finally {
      setAdding(false);
    }
  }

  async function remove(c: ClosedDateRow) {
    if (removing) return;
    setRemoving(c.id);
    const label = dayLabel(c.day);
    try {
      const r = await removeClosedDate({ tenantId, day: c.day });
      if (!r.ok) {
        show(settingsMessage(r.code), { failure: true });
        return;
      }
      // The database hands the reason back so Undo can put the day back exactly as it was.
      mark(c.day, true);
      const kept = typeof r.data.reason === "string" ? r.data.reason : null;
      show(SETTINGS_SAVED.closedRemoved(label), {
        undo: async () => {
          mark(c.day, false);
          const back = await addClosedDate({ tenantId, day: c.day, reason: kept }).catch(() => ({ ok: false as const, code: "failed" as const }));
          if (!back.ok) mark(c.day, true);
          show(back.ok ? SETTINGS_SAVED.undone : settingsMessage(back.code), { failure: !back.ok });
        },
      });
    } catch {
      show(settingsMessage("failed"), { failure: true });
    } finally {
      setRemoving(null);
    }
  }

  return (
    <section aria-labelledby="sched-closed-heading" className="flex flex-col gap-3" data-testid="sched-closed">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id="sched-closed-heading" className="text-lg font-semibold">Closed days</h2>
        <p className="text-sm text-muted-foreground">Holidays and days off. Your receptionist offers no time on these days, even inside your opening hours.</p>
      </div>

      <form noValidate onSubmit={add} className="flex flex-col gap-3 rounded-lg border bg-card p-4 xl:flex-row xl:items-end">
        <Field id={`${ids}-day`} label="Day" error={problem ?? undefined} className="xl:w-48">
          <Input
            id={`${ids}-day`}
            name="day"
            type="date"
            min={today}
            value={day}
            className="h-11"
            aria-invalid={problem ? true : undefined}
            aria-describedby={describedBy(`${ids}-day`, undefined, problem ?? undefined)}
            onChange={(e) => {
              setDay(e.target.value);
              setProblem(null);
            }}
          />
        </Field>
        <Field id={`${ids}-reason`} label="Reason (optional)" className="xl:flex-1">
          <Input
            id={`${ids}-reason`}
            name="reason"
            value={reason}
            maxLength={CLOSED_REASON_MAX + 20}
            autoComplete="off"
            placeholder="Christmas Day"
            className="h-11"
            onChange={(e) => {
              setReason(e.target.value);
              setProblem(null);
            }}
          />
        </Field>
        <Button type="submit" className="min-h-11" disabled={adding}>
          {adding ? "Adding" : "Add closed day"}
        </Button>
      </form>

      <div role="status" data-testid="sched-closed-booked" className="empty:-mt-3">
        {note && (
          <p className="rounded-lg border border-warning bg-warning-soft p-3 text-sm">
            {dayLabel(note.day)} is closed, but {bookedVisitsNote(note.count)}{" "}
            <Link
              href={dayViewHref(note.day)}
              className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              See visits on {dayLabel(note.day)}
            </Link>
          </p>
        )}
      </div>

      {upcoming.length === 0 ? (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground" data-testid="sched-closed-empty">
          No closed days are coming up. Add holidays here so your receptionist does not book on them.
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border bg-card" data-testid="sched-closed-list">
          {upcoming.map((c) => (
            <li key={c.id} className="flex flex-col gap-2 p-4 lg:flex-row lg:items-center lg:justify-between" data-testid={`closed-${c.day}`}>
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-sm font-medium">{dayLabel(c.day)}</p>
                {c.reason && <p className="text-sm text-muted-foreground break-words">{c.reason}</p>}
              </div>
              <Button type="button" variant="outline" className="min-h-11" disabled={removing === c.id} onClick={() => void remove(c)}>
                Remove<span className="sr-only"> {dayLabel(c.day)}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {pastCount > 0 && <p className="text-sm text-muted-foreground">{pastCount === 1 ? "1 earlier closed day is not shown." : `${pastCount} earlier closed days are not shown.`}</p>}
    </section>
  );
}
