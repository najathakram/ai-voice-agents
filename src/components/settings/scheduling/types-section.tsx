"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { saveAppointmentType, setAppointmentTypeActive } from "@/modules/scheduling/actions";
import type { AppointmentTypeRow } from "@/modules/scheduling/types";
import { ConfirmDialog } from "./confirm-dialog";
import { Field, describedBy, focusReturn, selectClass } from "./fields";
import {
  LIMITS,
  NEW_TYPE_DRAFT,
  SETTINGS_SAVED,
  TYPE_NAME_MAX,
  describeType,
  leadOptions,
  settingsMessage,
  typeProblems,
  typeToDraft,
  typeValues,
  valuesOfType,
  type TypeDraft,
  type TypeField,
} from "./model";
import type { ToastHost } from "./toast-host";

type OpenDialog = { kind: "add" } | { kind: "edit"; id: string } | null;

const FIELD_ORDER: TypeField[] = ["name", "duration", "before", "after", "lead", "horizon"];

/** Visit types: name, length, time kept before and after, and how soon and how far ahead the receptionist may book. */
export function TypesSection({ types, show }: { types: AppointmentTypeRow[]; show: ToastHost["show"] }) {
  const tenantId = useTenantStamp();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [turningOff, setTurningOff] = useState<AppointmentTypeRow | null>(null);
  const [offError, setOffError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const returnTo = useRef("");

  const sorted = [...types].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  const editing = dialog?.kind === "edit" ? (types.find((t) => t.id === dialog.id) ?? null) : null;

  async function setActive(t: AppointmentTypeRow, active: boolean): Promise<boolean> {
    setBusy(t.id);
    try {
      const r = await setAppointmentTypeActive({ tenantId, id: t.id, active });
      if (!r.ok) {
        if (active) show(settingsMessage(r.code, t.name), { failure: true });
        else setOffError(settingsMessage(r.code, t.name));
        return false;
      }
      show(active ? SETTINGS_SAVED.typeOn(t.name) : SETTINGS_SAVED.typeOff(t.name), {
        undo: async () => {
          const back = await setAppointmentTypeActive({ tenantId, id: t.id, active: !active });
          show(back.ok ? SETTINGS_SAVED.undone : settingsMessage(back.code, t.name), { failure: !back.ok });
        },
      });
      return true;
    } catch {
      const text = settingsMessage("failed");
      if (active) show(text, { failure: true });
      else setOffError(text);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function confirmOff() {
    if (!turningOff || busy) return;
    setOffError(null);
    if (await setActive(turningOff, false)) setTurningOff(null);
  }

  return (
    <section aria-labelledby="sched-types-heading" className="flex flex-col gap-3" data-testid="sched-types">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="sched-types-heading" className="text-lg font-semibold">Visit types</h2>
          <p className="text-sm text-muted-foreground">The kinds of visit your receptionist can book, and the rules for each.</p>
        </div>
        <Button type="button" className="min-h-11" data-return="type-add" onClick={() => setDialog({ kind: "add" })}>
          Add a visit type
        </Button>
      </div>

      {sorted.length === 0 ? (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground" data-testid="sched-types-empty">
          No visit types yet. Add one, such as a first consultation, so your receptionist knows what it can book and for how long.
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border bg-card" data-testid="sched-types-list">
          {sorted.map((t) => (
            <li key={t.id} className="flex flex-col gap-3 p-4 lg:flex-row lg:items-start lg:justify-between" data-testid={`type-${t.name}`}>
              <div className="flex min-w-0 flex-col gap-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <span className="break-words">{t.name}</span>
                  {!t.active && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Turned off</span>}
                </p>
                <p className="text-sm text-muted-foreground">{describeType(t)}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" className="min-h-11" data-return={`type-${t.id}-edit`} onClick={() => setDialog({ kind: "edit", id: t.id })}>
                  Edit<span className="sr-only"> {t.name}</span>
                </Button>
                {t.active ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={busy === t.id}
                    data-return={`type-${t.id}-state`}
                    onClick={() => {
                      returnTo.current = `type-${t.id}-state`;
                      setOffError(null);
                      setTurningOff(t);
                    }}
                  >
                    Turn off<span className="sr-only"> {t.name}</span>
                  </Button>
                ) : (
                  <Button type="button" variant="outline" className="min-h-11" disabled={busy === t.id} data-return={`type-${t.id}-state`} onClick={() => void setActive(t, true)}>
                    Turn on<span className="sr-only"> {t.name}</span>
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {dialog && (
        <TypeDialog
          key={dialog.kind === "edit" ? dialog.id : "add"}
          existing={editing}
          show={show}
          returnKey={dialog.kind === "edit" ? `type-${dialog.id}-edit` : "type-add"}
          onClose={() => setDialog(null)}
        />
      )}

      <ConfirmDialog
        open={turningOff !== null}
        title={`Turn off ${turningOff?.name ?? ""}?`}
        description="Your receptionist stops offering this kind of visit. Visits already booked stay as they are. You can turn it back on at any time, or press Undo straight after."
        confirmLabel="Turn off"
        cancelLabel="Keep it on"
        busy={busy !== null}
        error={offError}
        onConfirm={() => void confirmOff()}
        onClose={() => setTurningOff(null)}
        returnFocus={() => focusReturn(returnTo.current)()}
      />
    </section>
  );
}

function TypeDialog({ existing, show, returnKey, onClose }: { existing: AppointmentTypeRow | null; show: ToastHost["show"]; returnKey: string; onClose: () => void }) {
  const tenantId = useTenantStamp();
  const ids = useId();
  const [draft, setDraft] = useState<TypeDraft>(() => (existing ? typeToDraft(existing) : NEW_TYPE_DRAFT));
  const [errors, setErrors] = useState<Partial<Record<TypeField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const base = existing ? typeToDraft(existing) : null;
  const dirty = !base || FIELD_ORDER.some((f) => draft[f].trim() !== base[f]);

  function set(key: TypeField, value: string) {
    setDraft((d) => ({ ...d, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    setFormError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const found = typeProblems(draft);
    const firstBad = FIELD_ORDER.find((f) => found[f]);
    if (firstBad) {
      setErrors(found);
      document.getElementById(`${ids}-${firstBad}`)?.focus();
      return;
    }
    if (!dirty) {
      onClose();
      return;
    }
    const values = typeValues(draft);
    setSaving(true);
    setFormError(null);
    try {
      const r = await saveAppointmentType({ tenantId, typeId: existing?.id ?? null, ...values });
      if (!r.ok) {
        setFormError(settingsMessage(r.code, values.name));
        return;
      }
      onClose();
      if (!existing) {
        show(SETTINGS_SAVED.typeAdded(values.name));
        return;
      }
      const old = valuesOfType(existing);
      show(SETTINGS_SAVED.typeSaved(values.name), {
        undo: async () => {
          const back = await saveAppointmentType({ tenantId, typeId: existing.id, ...old });
          show(back.ok ? SETTINGS_SAVED.undone : settingsMessage(back.code, old.name), { failure: !back.ok });
        },
      });
    } catch {
      setFormError(settingsMessage("failed"));
    } finally {
      setSaving(false);
    }
  }

  const number = (field: Exclude<TypeField, "name" | "lead">, label: string, hint: string | undefined, unitWidth = "w-32") => (
    <Field id={`${ids}-${field}`} label={label} hint={hint} error={errors[field]} className={unitWidth}>
      <Input
        id={`${ids}-${field}`}
        name={field}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={draft[field]}
        maxLength={6}
        className="h-11"
        aria-invalid={errors[field] ? true : undefined}
        aria-describedby={describedBy(`${ids}-${field}`, hint, errors[field])}
        onChange={(e) => set(field, e.target.value)}
      />
    </Field>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent
        aria-describedby={`${ids}-desc`}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focusReturn(returnKey)();
        }}
      >
        <DialogHeader>
          <DialogTitle>{existing ? `Edit ${existing.name}` : "Add a visit type"}</DialogTitle>
          <DialogDescription id={`${ids}-desc`}>These rules apply to every visit of this type, for everyone who does it.</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="flex flex-col gap-4">
          <Field id={`${ids}-name`} label="Name" error={errors.name}>
            <Input
              id={`${ids}-name`}
              name="name"
              value={draft.name}
              maxLength={TYPE_NAME_MAX + 20}
              autoComplete="off"
              className="h-11"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={describedBy(`${ids}-name`, undefined, errors.name)}
              onChange={(e) => set("name", e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-4">
            {number("duration", "Length (minutes)", `${LIMITS.duration.min} to ${LIMITS.duration.max}.`)}
            {number("before", "Kept free before (minutes)", "Travel or setup.", "w-44")}
            {number("after", "Kept free after (minutes)", "Cleanup or buffer.", "w-44")}
          </div>
          <Field id={`${ids}-lead`} label="Notice needed" hint="The receptionist will not book a time sooner than this." error={errors.lead}>
            <select
              id={`${ids}-lead`}
              name="lead"
              className={selectClass}
              value={draft.lead}
              aria-invalid={errors.lead ? true : undefined}
              aria-describedby={describedBy(`${ids}-lead`, "hint", errors.lead)}
              onChange={(e) => set("lead", e.target.value)}
            >
              {leadOptions(draft.lead).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          {number("horizon", "Days ahead it can be booked", `${LIMITS.horizon.min} to ${LIMITS.horizon.max} days.`, "w-56")}
          {formError && (
            <p role="alert" className="rounded-md border border-destructive/40 bg-danger-soft p-3 text-sm text-foreground" data-testid="type-error">
              {formError}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-11" disabled={saving}>
              {saving ? "Saving" : existing ? "Save changes" : "Add visit type"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
