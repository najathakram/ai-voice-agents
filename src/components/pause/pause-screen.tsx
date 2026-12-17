"use client";

import { useCallback, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QueueToast, type ToastState } from "@/components/today/queue-toast";
import { cancelScheduledPause, pauseNow, reopenPause, resumeNow, retryRouting, schedulePause } from "@/modules/pause/actions";
import { pauseMessage } from "@/modules/pause/model";
import { confirmLine, MAX_AHEAD_DAYS, MAX_SPAN_DAYS, addDays, validateSchedule, type ScheduleField } from "@/modules/pause/schedule";
import type { PauseView } from "@/modules/pause/types";
import { TONE_CLASS } from "./tone";

export interface PauseScreenScheduled {
  id: string;
  /** "from Dec 24 at 12:00 am until Dec 27 at 12:00 am", formatted on the server. */
  window: string;
  zone: string;
  running: boolean;
}

export interface PauseScreenHistory {
  id: number;
  text: string;
  who: string;
  when: string;
}

export interface PauseScreenProps {
  view: PauseView;
  paused: boolean;
  /** Why the pause is on: a scheduled pause that is running ends when the switch is turned on, and says so. */
  kind: "manual" | "scheduled" | null;
  hasVoicemail: boolean;
  /** False while call routing is not connected: a saved pause is not active, and the schedule line says so. */
  routingActive: boolean;
  /** Today's date in the business's zone ("2026-12-11"). */
  today: string;
  zoneLabel: string;
  scheduled: PauseScreenScheduled[];
  history: PauseScreenHistory[];
}

type Shown = ToastState & { text: string };

/** The Pause section for owners and managers: the switch, what is true now, scheduled pauses and recent changes. */
export function PauseScreen(props: PauseScreenProps) {
  const { view, paused, kind, hasVoicemail, routingActive, today, zoneLabel, scheduled, history } = props;
  const router = useRouter();
  const tenantId = useTenantStamp();
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<Shown | null>(null);
  const [undo, setUndo] = useState<(() => Promise<void>) | null>(null);
  const toastKey = useRef(0);
  const switchRef = useRef<HTMLButtonElement>(null);

  const [firstDay, setFirstDay] = useState("");
  const [lastDay, setLastDay] = useState("");
  const [errors, setErrors] = useState<Partial<Record<ScheduleField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const showToast = useCallback((text: string, withUndo: boolean, tone: ToastState["kind"] = "success") => {
    toastKey.current += 1;
    setToast({ key: toastKey.current, text, message: text, undo: withUndo, kind: tone });
  }, []);

  // A refusal because this page is for another business keeps the page as it is: a refresh would swap it for the other business's.
  const stale = useRef(false);
  const say = (code: Parameters<typeof pauseMessage>[0]) => {
    if (code === "stale_tenant") stale.current = true;
    return pauseMessage(code);
  };
  const refresh = useCallback(() => {
    if (stale.current) stale.current = false;
    else router.refresh();
  }, [router]);

  async function putBack(pausedIds: string[]) {
    setBusy(true);
    try {
      const r = await reopenPause(tenantId, pausedIds);
      setUndo(null);
      if (r.ok) showToast("Pause put back.", false);
      else showToast(say(r.code), false, "failure");
    } catch {
      showToast(pauseMessage("failed"), false, "failure");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  /** Undo of "Pause saved": ends only the pause that save made, never a scheduled pause that began since. */
  async function takeBack(pauseId: string) {
    setBusy(true);
    try {
      const r = await resumeNow(tenantId, [pauseId]);
      setUndo(null);
      if (r.ok) showToast("Pause taken back.", false);
      else showToast(say(r.code), false, "failure");
    } catch {
      showToast(pauseMessage("failed"), false, "failure");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function onToggle() {
    if (busy) return;
    setBusy(true);
    try {
      if (paused) {
        const r = await resumeNow(tenantId);
        if (!r.ok) {
          showToast(say(r.code), false, "failure");
        } else if (r.ids.length === 0) {
          showToast("Nothing was paused.", false);
        } else {
          setUndo(() => () => putBack(r.ids));
          showToast("Pause ended.", true);
        }
      } else {
        const r = await pauseNow(tenantId);
        if (!r.ok) {
          showToast(say(r.code), false, "failure");
        } else if (r.already) {
          showToast("Already paused.", false);
        } else {
          setUndo(() => () => takeBack(r.id));
          showToast("Pause saved.", true);
        }
      }
    } catch {
      showToast(pauseMessage("failed"), false, "failure");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function onTryAgain() {
    if (busy) return;
    setBusy(true);
    try {
      const r = await retryRouting(tenantId);
      if (r.staleTenant) stale.current = true;
      showToast(r.ok ? "Checked again." : r.staleTenant ? pauseMessage("stale_tenant") : "Still not working. We keep trying.", false, r.ok ? "success" : "failure");
    } catch {
      showToast(pauseMessage("failed"), false, "failure");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function onSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    const problem = validateSchedule(firstDay, lastDay, today);
    if (problem) {
      setErrors(problem.field ? { [problem.field]: problem.message } : {});
      if (!problem.field) setFormError(problem.message);
      document.getElementById(`${ids}-${problem.field === "last_day" ? "last" : "first"}`)?.focus();
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const r = await schedulePause({ tenantId, firstDay, lastDay });
      if (r.ok) {
        setFirstDay("");
        setLastDay("");
        setUndo(null);
        showToast("Pause scheduled.", false);
      } else if (r.code === "invalid" && r.field) {
        setErrors({ [r.field]: pauseMessage("invalid") });
      } else {
        setFormError(say(r.code));
      }
    } catch {
      setFormError(pauseMessage("failed"));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function onCancel(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await cancelScheduledPause(tenantId, id);
      setUndo(null);
      if (r.ok) showToast("Scheduled pause cancelled.", false);
      else showToast(say(r.code), false, "failure");
    } catch {
      showToast(pauseMessage("failed"), false, "failure");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const answering = !paused;
  const switchBlocked = answering && !hasVoicemail;
  const ready = firstDay !== "" && lastDay !== "" && validateSchedule(firstDay, lastDay, today) === null;
  const maxFirst = addDays(today, MAX_AHEAD_DAYS);
  const lastMin = firstDay || today;
  const lastMax = firstDay ? addDays(firstDay, MAX_SPAN_DAYS - 1) : addDays(today, MAX_AHEAD_DAYS + MAX_SPAN_DAYS - 1);

  return (
    <section aria-labelledby={`${ids}-h`} className="flex max-w-xl flex-col gap-8">
      <div className="flex flex-col gap-1">
        <h1 id={`${ids}-h`} className="text-2xl font-semibold">Pause</h1>
        <p className="text-sm text-muted-foreground">
          Stop your receptionist from answering while you are away. You need a voicemail number in Business settings so calls have somewhere to go.
        </p>
      </div>

      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4 rounded-lg border bg-card p-4">
          <div className="flex min-w-0 flex-col gap-1">
            <span id={`${ids}-sw`} className="font-medium">Answer calls</span>
            <span id={`${ids}-sw-hint`} className="text-sm text-muted-foreground">
              {switchBlocked
                ? "Add a voicemail number in Business settings to be able to pause."
                : paused
                  ? kind === "scheduled"
                    ? "Turn on to end the pause that is running now. Pauses scheduled for later stay."
                    : "Turn on to end the pause."
                  : "Turn off to pause now. You can turn it back on any time."}
            </span>
            {switchBlocked && (
              <Link href="/settings/business" className="min-h-11 w-fit py-2 text-sm font-medium text-primary underline-offset-4 hover:underline">
                Go to Business settings
              </Link>
            )}
          </div>
          <button
            ref={switchRef}
            type="button"
            role="switch"
            aria-checked={answering}
            aria-labelledby={`${ids}-sw`}
            aria-describedby={`${ids}-sw-hint ${ids}-view`}
            disabled={switchBlocked}
            aria-busy={busy || undefined}
            onClick={onToggle}
            data-testid="pause-switch"
            className="inline-flex h-11 w-16 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-50"
          >
            <span aria-hidden="true" className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${answering ? "bg-primary" : "bg-muted-foreground/40"}`}>
              <span className={`absolute left-1 size-5 rounded-full bg-white shadow transition-transform ${answering ? "translate-x-5" : ""}`} />
            </span>
          </button>
        </div>

        <div id={`${ids}-view`} aria-live="polite" data-testid="pause-view">
          <div className={`flex flex-col gap-2 rounded-lg p-4 ${TONE_CLASS[view.tone]}`} data-view={view.key}>
            <p className="font-medium">{view.title}</p>
            {view.detail && <p className="text-sm text-muted-foreground">{view.detail}</p>}
            {view.tryAgain && (
              <div>
                <Button type="button" variant="outline" className="min-h-11" onClick={onTryAgain}>
                  Try again
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Scheduled pauses</h2>
        {scheduled.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pauses are scheduled.</p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="pause-scheduled">
            {scheduled.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3 text-sm">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{s.running ? "Running now" : "Scheduled"}</span>
                  <span className="break-words">{s.window} ({s.zone})</span>
                </div>
                {s.running ? (
                  <span className="text-muted-foreground">Turn the switch on to end it.</span>
                ) : (
                  <Button type="button" variant="outline" className="min-h-11" onClick={() => onCancel(s.id)}>
                    Cancel pause
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        <form noValidate onSubmit={onSchedule} className="flex flex-col gap-4 rounded-lg border bg-card p-4" aria-label="Schedule a pause">
          <p className="font-medium">Schedule a pause</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-first`}>First day</Label>
              <Input
                id={`${ids}-first`}
                type="date"
                value={firstDay}
                min={today}
                max={maxFirst}
                className="h-11"
                aria-invalid={errors.first_day ? true : undefined}
                aria-describedby={errors.first_day ? `${ids}-first-err` : undefined}
                onChange={(e) => {
                  setFirstDay(e.target.value);
                  setErrors((x) => ({ ...x, first_day: undefined }));
                }}
              />
              {errors.first_day && <p id={`${ids}-first-err`} className="text-sm text-destructive">{errors.first_day}</p>}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-last`}>Last day</Label>
              <Input
                id={`${ids}-last`}
                type="date"
                value={lastDay}
                min={lastMin}
                max={lastMax}
                className="h-11"
                aria-invalid={errors.last_day ? true : undefined}
                aria-describedby={errors.last_day ? `${ids}-last-err` : undefined}
                onChange={(e) => {
                  setLastDay(e.target.value);
                  setErrors((x) => ({ ...x, last_day: undefined }));
                }}
              />
              {errors.last_day && <p id={`${ids}-last-err`} className="text-sm text-destructive">{errors.last_day}</p>}
            </div>
          </div>
          <p className="text-sm text-muted-foreground" data-testid="pause-confirm-line">
            {ready ? confirmLine(firstDay, lastDay, zoneLabel, routingActive) : `Both days are included. Times are in ${zoneLabel}. A pause can last up to 60 days.`}
          </p>
          {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          {!hasVoicemail && (
            <p className="text-sm text-muted-foreground">
              Add a voicemail number in <Link href="/settings/business" className="font-medium text-primary underline-offset-4 hover:underline">Business settings</Link> to schedule a pause.
            </p>
          )}
          <div>
            <Button type="submit" className="min-h-11" disabled={!hasVoicemail}>
              Schedule pause
            </Button>
          </div>
        </form>
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Recent changes</h2>
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">No changes yet.</p>
        ) : (
          <ol className="flex flex-col divide-y rounded-lg border bg-card text-sm" data-testid="pause-history">
            {history.map((h) => (
              <li key={h.id} className="flex flex-col gap-0.5 p-3">
                <span className="font-medium">{h.text}</span>
                <span className="text-muted-foreground">{h.who}, {h.when}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6">
        {toast && (
          <QueueToast
            key={toast.key}
            toast={{ key: toast.key, message: toast.text, undo: toast.undo, kind: toast.kind }}
            onUndo={() => {
              const run = undo;
              setToast(null);
              // Focus goes back to the switch, never to the page body (L-018).
              if (run) void run().finally(() => switchRef.current?.focus());
            }}
            onDismiss={() => setToast(null)}
          />
        )}
      </div>
    </section>
  );
}
