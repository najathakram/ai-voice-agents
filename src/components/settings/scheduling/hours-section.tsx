"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { setBusinessHours } from "@/modules/scheduling/actions";
import type { BusinessHoursRow } from "@/modules/scheduling/types";
import { ConfirmDialog } from "./confirm-dialog";
import { focusReturn } from "./fields";
import {
  SETTINGS_SAVED,
  STANDARD_LABEL,
  WEEKDAY_NAME,
  WEEK_ORDER,
  hoursKey,
  hoursPayload,
  hoursProblems,
  openDayCount,
  parsePreviousHours,
  settingsMessage,
  standardWeek,
  weekFromRows,
  type DayDraft,
} from "./model";
import type { ToastHost } from "./toast-host";

/**
 * Opening hours for the week. Edit the draft and press Save, or press the standard week for a one-click save with
 * Undo. The draft keeps the week it was loaded from (L-025). This catches a changed week only when the page has
 * received it (after this person's own save or a navigation); a true compare needs a version on `business_hours_set`
 * (follow-up), so a colleague's save with no refresh in between can still be overwritten.
 */
export function HoursSection({ hours, timezoneLabel, show }: { hours: BusinessHoursRow[]; timezoneLabel: string; show: ToastHost["show"] }) {
  const ids = useId();
  const tenantId = useTenantStamp();
  const savedDays = weekFromRows(hours);
  const savedKey = hoursKey(savedDays);

  const [draft, setDraft] = useState<DayDraft[]>(savedDays);
  const [baseKey, setBaseKey] = useState(savedKey);
  const [seen, setSeen] = useState(savedKey);
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const [problems, setProblems] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);
  const [confirmingClosed, setConfirmingClosed] = useState(false);
  const [confirmingStandard, setConfirmingStandard] = useState(false);

  const draftKey = hoursKey(draft);
  const dirty = draftKey !== baseKey;
  useUnsavedGuard(dirty && !saving);

  // The saved week changed on the server: take it when there is nothing to lose, and ask when there is.
  if (savedKey !== seen) {
    setSeen(savedKey);
    if (draftKey === savedKey) {
      setBaseKey(savedKey);
      setChangedElsewhere(false);
    } else if (!dirty) {
      setDraft(savedDays);
      setBaseKey(savedKey);
      setChangedElsewhere(false);
    } else {
      setChangedElsewhere(true);
    }
  }

  function loadLatest() {
    setDraft(savedDays);
    setBaseKey(savedKey);
    setProblems({});
    setChangedElsewhere(false);
  }

  function update(weekday: number, patch: Partial<DayDraft>) {
    setDraft((d) => d.map((x) => (x.weekday === weekday ? { ...x, ...patch } : x)));
    setProblems((p) => {
      if (!(weekday in p)) return p;
      const next = { ...p };
      delete next[weekday];
      return next;
    });
  }

  async function write(days: DayDraft[], done: string) {
    setSaving(true);
    try {
      const r = await setBusinessHours({ tenantId, hours: hoursPayload(days) });
      if (!r.ok) {
        show(settingsMessage(r.code), { failure: true });
        return;
      }
      const previous = parsePreviousHours(r.data.previous);
      setDraft(days);
      setBaseKey(hoursKey(days));
      setProblems({});
      setChangedElsewhere(false);
      show(done, {
        undo: previous
          ? async () => {
              const back = await setBusinessHours({ tenantId, hours: previous });
              if (!back.ok) return show(settingsMessage(back.code), { failure: true });
              const week = weekFromRows(previous);
              setDraft(week);
              setBaseKey(hoursKey(week));
              show(SETTINGS_SAVED.undone);
            }
          : undefined,
      });
    } catch {
      show(settingsMessage("failed"), { failure: true });
    } finally {
      setSaving(false);
    }
  }

  function save(e?: React.FormEvent) {
    e?.preventDefault();
    if (saving || !dirty || changedElsewhere) return;
    const found = hoursProblems(draft);
    const first = WEEK_ORDER.find((w) => w in found);
    if (first !== undefined) {
      setProblems(found);
      document.getElementById(`${ids}-closes-${first}`)?.focus();
      return;
    }
    if (openDayCount(draft) === 0) {
      setConfirmingClosed(true);
      return;
    }
    void write(draft, SETTINGS_SAVED.hoursSaved);
  }

  function standard() {
    if (saving) return;
    if (dirty) {
      setConfirmingStandard(true);
      return;
    }
    applyStandard();
  }

  function applyStandard() {
    const week = standardWeek();
    if (hoursKey(week) === savedKey && !dirty) {
      show("Those are already your opening hours.");
      return;
    }
    void write(week, SETTINGS_SAVED.hoursStandard);
  }

  return (
    <section aria-labelledby="sched-hours-heading" className="flex flex-col gap-3" data-testid="sched-hours">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id="sched-hours-heading" className="text-lg font-semibold">Opening hours</h2>
        <p className="text-sm text-muted-foreground">Visits are only booked inside these hours. Times are in {timezoneLabel}.</p>
      </div>

      {savedKey === "" && (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground" data-testid="sched-hours-empty">
          No opening hours are set, so your receptionist cannot book any visit. Use the standard week, or set your own days and times below.
        </p>
      )}

      {changedElsewhere && (
        <div role="alert" className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-card p-4 text-sm" data-testid="sched-hours-changed">
          <p>Someone else changed the opening hours while you were editing. Your changes are not saved. Load the latest hours, then make your changes again.</p>
          <div>
            <Button type="button" variant="outline" className="min-h-11" onClick={loadLatest}>
              Load latest
            </Button>
          </div>
        </div>
      )}

      <div>
        <Button type="button" variant="outline" className="min-h-11 whitespace-normal text-left" data-return="hours-standard" disabled={saving} onClick={standard}>
          {STANDARD_LABEL}
        </Button>
      </div>

      <form noValidate onSubmit={save} className="flex flex-col gap-3">
        <ul className="flex flex-col divide-y rounded-lg border bg-card" data-testid="sched-hours-list">
          {draft.map((d) => {
            const name = WEEKDAY_NAME[d.weekday] ?? "";
            const problem = problems[d.weekday];
            return (
              <li key={d.weekday} className="flex flex-col gap-2 p-3 xl:flex-row xl:items-center xl:gap-4" data-testid={`hours-${name}`}>
                <Label className="min-h-11 w-40 shrink-0 cursor-pointer gap-3 font-medium">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-primary"
                    checked={d.open}
                    onChange={(e) => update(d.weekday, { open: e.target.checked })}
                  />
                  {name}
                </Label>
                {d.open ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id={`${ids}-opens-${d.weekday}`}
                      type="time"
                      aria-label={`${name} opens`}
                      value={d.opens}
                      className="h-11 w-36"
                      aria-invalid={problem ? true : undefined}
                      aria-describedby={problem ? `${ids}-err-${d.weekday}` : undefined}
                      onChange={(e) => update(d.weekday, { opens: e.target.value })}
                    />
                    <span aria-hidden="true" className="text-sm text-muted-foreground">to</span>
                    <Input
                      id={`${ids}-closes-${d.weekday}`}
                      type="time"
                      aria-label={`${name} closes`}
                      value={d.closes}
                      className="h-11 w-36"
                      aria-invalid={problem ? true : undefined}
                      aria-describedby={problem ? `${ids}-err-${d.weekday}` : undefined}
                      onChange={(e) => update(d.weekday, { closes: e.target.value })}
                    />
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">Closed</p>
                )}
                {problem && (
                  <p id={`${ids}-err-${d.weekday}`} className="text-sm text-destructive">
                    {problem}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="min-h-11" data-return="hours-save" disabled={!dirty || saving || changedElsewhere}>
            {saving ? "Saving" : "Save hours"}
          </Button>
          {dirty && !saving && (
            <Button type="button" variant="outline" className="min-h-11" onClick={loadLatest}>
              Discard changes
            </Button>
          )}
          {!dirty && !saving && <span className="text-sm text-muted-foreground">Nothing to save yet.</span>}
        </div>
      </form>

      <ConfirmDialog
        open={confirmingStandard}
        title="Replace your changes?"
        description="You have changes that are not saved. The standard week replaces them. Undo puts back the hours that were saved before, not your unsaved changes."
        confirmLabel="Use standard hours"
        cancelLabel="Keep editing"
        busy={saving}
        error={null}
        onConfirm={() => {
          setConfirmingStandard(false);
          applyStandard();
        }}
        onClose={() => setConfirmingStandard(false)}
        returnFocus={focusReturn("hours-standard")}
      />

      <ConfirmDialog
        open={confirmingClosed}
        title="Close every day?"
        description="With every day closed, your receptionist cannot book any visit. You can press Undo straight after, or set your hours again at any time."
        confirmLabel="Save with every day closed"
        cancelLabel="Keep editing"
        busy={saving}
        error={null}
        onConfirm={() => {
          setConfirmingClosed(false);
          void write(draft, SETTINGS_SAVED.hoursSaved);
        }}
        onClose={() => setConfirmingClosed(false)}
        returnFocus={focusReturn("hours-save")}
      />
    </section>
  );
}
