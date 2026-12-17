"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveStaff, setStaffActive, setStaffTypes } from "@/modules/scheduling/actions";
import { othersOnSameAccount } from "@/modules/scheduling/google-account";
import { STAFF_COLORS, type AppointmentTypeRow, type CalendarLeftover, type ConnectionRow, type StaffColor, type StaffRow } from "@/modules/scheduling/types";
import { ConfirmDialog } from "./confirm-dialog";
import { Field, describedBy, focusReturn, selectClass } from "./fields";
import { schedulingFootnote } from "./google-model";
import { GoogleRow } from "./google-row";
import {
  COLOR_CLASS,
  COLOR_LABEL,
  SETTINGS_SAVED,
  STAFF_LABEL_MAX,
  STAFF_NAME_MAX,
  personProblems,
  sameIds,
  settingsMessage,
  visitTypesLine,
  type MemberOption,
  type PersonDraft,
  type PersonField,
} from "./model";
import type { ToastHost } from "./toast-host";

interface PeopleProps {
  people: StaffRow[];
  types: AppointmentTypeRow[];
  staffTypes: Record<string, string[]>;
  /** Null when the team list could not be read: linking is then unavailable and says so. */
  members: MemberOption[] | null;
  /** What each person's Google Calendar row needs (S6 B8). */
  google: GoogleData;
  show: ToastHost["show"];
}

export interface GoogleData {
  /** Google sign-in is set up for this workspace. */
  configured: boolean;
  isOwner: boolean;
  connections: ConnectionRow[];
  leftovers: CalendarLeftover[];
  /** The server's clock when the page was made. */
  nowIso: string;
  timeZone: string;
}

type OpenDialog = { kind: "add" } | { kind: "edit"; id: string } | null;

function idOf(data: Record<string, unknown>): string | null {
  return typeof data.id === "string" ? data.id : null;
}

function previousIds(data: Record<string, unknown>): string[] | null {
  const p = data.previous_type_ids;
  return Array.isArray(p) && p.every((x) => typeof x === "string") ? (p as string[]) : null;
}

/** People who do visits: add, edit (name, role label, colour, team member, visit types), deactivate and reactivate. */
export function PeopleSection({ people, types, staffTypes, members, google, show }: PeopleProps) {
  const tenantId = useTenantStamp();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [deactivating, setDeactivating] = useState<StaffRow | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const returnTo = useRef("");

  const footnote = schedulingFootnote(google.connections);
  const sorted = [...people].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  const editing = dialog?.kind === "edit" ? (people.find((p) => p.id === dialog.id) ?? null) : null;
  const memberName = (userId: string | null) => members?.find((m) => m.userId === userId)?.name ?? null;
  // Upcoming visits P26 says are not on Google because the connection is gone (the same rule as the banner on the Appointments screen).
  const missingFor = (staffId: string) =>
    google.leftovers.filter((l) => l.staffId === staffId && l.problem === "no_calendar" && Date.parse(l.startsAt) > Date.parse(google.nowIso)).length;
  // Other people on the same Google calendar (the calendar id is the real one Google returned, so equal ids are one calendar).
  const sharedWith = (p: StaffRow) => {
    const mine = google.connections.find((c) => c.staffId === p.id);
    if (!mine) return [];
    return google.connections
      .filter((c) => c.staffId !== p.id && c.providerCalendarId === mine.providerCalendarId)
      .map((c) => people.find((q) => q.id === c.staffId)?.name)
      .filter((n): n is string => typeof n === "string")
      .sort((a, b) => a.localeCompare(b));
  };

  // Other people with a live connection on the same Google account (the same rule Disconnect uses to decide whether to revoke at Google).
  const accountSharedWith = (p: StaffRow) =>
    othersOnSameAccount(google.connections, p.id)
      .map((id) => people.find((q) => q.id === id)?.name)
      .filter((n): n is string => typeof n === "string")
      .sort((a, b) => a.localeCompare(b));

  async function setActive(p: StaffRow, active: boolean): Promise<boolean> {
    setBusy(p.id);
    try {
      const r = await setStaffActive({ tenantId, id: p.id, active });
      if (!r.ok) {
        if (active) show(settingsMessage(r.code, p.name), { failure: true });
        else setDeactivateError(settingsMessage(r.code, p.name));
        return false;
      }
      show(active ? SETTINGS_SAVED.personOn(p.name) : SETTINGS_SAVED.personOff(p.name), {
        undo: async () => {
          const back = await setStaffActive({ tenantId, id: p.id, active: !active });
          show(back.ok ? SETTINGS_SAVED.undone : settingsMessage(back.code, p.name), { failure: !back.ok });
        },
      });
      return true;
    } catch {
      const text = settingsMessage("failed");
      if (active) show(text, { failure: true });
      else setDeactivateError(text);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function confirmDeactivate() {
    if (!deactivating || busy) return;
    setDeactivateError(null);
    if (await setActive(deactivating, false)) setDeactivating(null);
  }

  return (
    <section aria-labelledby="sched-people-heading" className="flex flex-col gap-3" data-testid="sched-people">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="sched-people-heading" className="text-lg font-semibold">People who do visits</h2>
          <p className="text-sm text-muted-foreground">Each person has their own calendar. The receptionist only books people who are active.</p>
        </div>
        <Button type="button" className="min-h-11" data-return="person-add" onClick={() => setDialog({ kind: "add" })}>
          Add a person
        </Button>
      </div>

      {sorted.length === 0 ? (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground" data-testid="sched-people-empty">
          No one is set up to do visits yet. Add the people who go out to customers, and yourself if you do visits too. Until then your receptionist cannot offer a time.
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border bg-card" data-testid="sched-people-list">
          {sorted.map((p) => {
            const linked = memberName(p.userId);
            return (
              <li key={p.id} className="flex flex-col gap-3 p-4 lg:flex-row lg:items-start lg:justify-between" data-testid={`person-${p.name}`}>
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span aria-hidden="true" className={`size-3 shrink-0 rounded-full ${COLOR_CLASS[p.color]}`} />
                    <span className="break-words">{p.name}</span>
                    <span className="text-xs font-normal text-muted-foreground">{COLOR_LABEL[p.color]}</span>
                    {!p.active && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Inactive</span>}
                  </p>
                  {p.roleLabel && <p className="text-sm text-muted-foreground break-words">{p.roleLabel}</p>}
                  <p className="text-sm text-muted-foreground">{visitTypesLine(staffTypes[p.id], types)}</p>
                  <p className="text-sm text-muted-foreground">
                    {p.userId ? `Linked to ${linked ?? "a team member"}.` : "Not linked to a team member."}
                  </p>
                  <div className="mt-2 border-t pt-2">
                    <GoogleRow
                      person={p}
                      connection={google.connections.find((c) => c.staffId === p.id) ?? null}
                      configured={google.configured}
                      isOwner={google.isOwner}
                      missingVisits={missingFor(p.id)}
                      sharedWith={sharedWith(p)}
                      accountSharedWith={accountSharedWith(p)}
                      leftovers={google.leftovers.filter((l) => l.staffId === p.id)}
                      nowIso={google.nowIso}
                      timeZone={google.timeZone}
                      show={show}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" className="min-h-11" data-return={`person-${p.id}-edit`} onClick={() => setDialog({ kind: "edit", id: p.id })}>
                    Edit<span className="sr-only"> {p.name}</span>
                  </Button>
                  {p.active ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      disabled={busy === p.id}
                      data-return={`person-${p.id}-state`}
                      onClick={() => {
                        returnTo.current = `person-${p.id}-state`;
                        setDeactivateError(null);
                        setDeactivating(p);
                      }}
                    >
                      Deactivate<span className="sr-only"> {p.name}</span>
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" className="min-h-11" disabled={busy === p.id} data-return={`person-${p.id}-state`} onClick={() => void setActive(p, true)}>
                      Reactivate<span className="sr-only"> {p.name}</span>
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {footnote && (
        <p className="text-sm text-muted-foreground" data-testid="google-footnote">
          {footnote}
        </p>
      )}

      {dialog && (
        <PersonDialog
          key={dialog.kind === "edit" ? dialog.id : "add"}
          existing={editing}
          existingTypeIds={editing ? (staffTypes[editing.id] ?? []) : []}
          people={people}
          types={types}
          members={members}
          show={show}
          returnKey={dialog.kind === "edit" ? `person-${dialog.id}-edit` : "person-add"}
          onClose={() => setDialog(null)}
        />
      )}

      <ConfirmDialog
        open={deactivating !== null}
        title={`Deactivate ${deactivating?.name ?? ""}?`}
        description="They stop being offered for new visits and their calendar is hidden from booking. Visits they already did stay in the history. You can reactivate them at any time, or press Undo straight after."
        confirmLabel="Deactivate"
        cancelLabel="Keep active"
        busy={busy !== null}
        error={deactivateError}
        onConfirm={() => void confirmDeactivate()}
        onClose={() => setDeactivating(null)}
        returnFocus={() => focusReturn(returnTo.current)()}
      />
    </section>
  );
}

function PersonDialog({
  existing,
  existingTypeIds,
  people,
  types,
  members,
  show,
  returnKey,
  onClose,
}: {
  existing: StaffRow | null;
  existingTypeIds: string[];
  people: StaffRow[];
  types: AppointmentTypeRow[];
  members: MemberOption[] | null;
  show: ToastHost["show"];
  returnKey: string;
  onClose: () => void;
}) {
  const ids = useId();
  const tenantId = useTenantStamp();
  const [draft, setDraft] = useState<PersonDraft>(() => ({
    name: existing?.name ?? "",
    roleLabel: existing?.roleLabel ?? "",
    color: existing?.color ?? STAFF_COLORS[people.length % STAFF_COLORS.length] ?? "blue",
    userId: existing?.userId ?? "",
    typeIds: [...existingTypeIds],
  }));
  const [errors, setErrors] = useState<Partial<Record<PersonField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const linkedElsewhere = new Set(people.filter((p) => p.id !== existing?.id && p.userId).map((p) => p.userId as string));
  const memberOptions = (members ?? []).filter((m) => m.active || m.userId === existing?.userId);
  const shownTypes = types.filter((t) => t.active || existingTypeIds.includes(t.id));

  const profileChanged =
    !existing ||
    existing.name !== draft.name.trim() ||
    (existing.roleLabel ?? "") !== draft.roleLabel.trim() ||
    existing.color !== draft.color ||
    (existing.userId ?? "") !== draft.userId;
  const typesChanged = !sameIds(draft.typeIds, existingTypeIds);
  const dirty = profileChanged || typesChanged;

  function set<K extends keyof PersonDraft>(key: K, value: PersonDraft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
    if (key === "name" || key === "roleLabel") setErrors((e) => ({ ...e, [key]: undefined }));
    setFormError(null);
  }

  function toggleType(id: string, on: boolean) {
    setDraft((d) => ({ ...d, typeIds: on ? [...d.typeIds, id] : d.typeIds.filter((x) => x !== id) }));
    setFormError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const found = personProblems(draft);
    if (found.name || found.roleLabel) {
      setErrors(found);
      document.getElementById(`${ids}-${found.name ? "name" : "label"}`)?.focus();
      return;
    }
    if (!dirty) {
      onClose();
      return;
    }
    const name = draft.name.trim();
    setSaving(true);
    setFormError(null);
    try {
      let staffId = existing?.id ?? null;
      if (profileChanged) {
        const r = await saveStaff({ tenantId, staffId, name, roleLabel: draft.roleLabel.trim() || null, color: draft.color, userId: draft.userId || null });
        if (!r.ok) {
          setFormError(settingsMessage(r.code, name));
          return;
        }
        staffId = idOf(r.data) ?? staffId;
      }
      let before: string[] | null = existingTypeIds;
      if (typesChanged) {
        if (!staffId) {
          setFormError(settingsMessage("failed"));
          return;
        }
        const t = await setStaffTypes({ tenantId, staffId, typeIds: draft.typeIds });
        if (!t.ok) {
          // The person row is already saved. Say so, and what is left to do, instead of leaving the screen unsure.
          if (profileChanged) {
            onClose();
            show(`${name} was ${existing ? "saved" : "added"}, but the visit types were not. Open Edit to set them again. ${settingsMessage(t.code, name)}`, { failure: true });
          } else setFormError(settingsMessage(t.code, name));
          return;
        }
        before = previousIds(t.data) ?? existingTypeIds;
      }
      onClose();
      const target = staffId;
      if (!existing || !target) {
        show(SETTINGS_SAVED.personAdded(name));
        return;
      }
      const old = existing;
      show(SETTINGS_SAVED.personSaved(name), {
        undo: async () => {
          if (profileChanged) {
            const back = await saveStaff({ tenantId, staffId: target, name: old.name, roleLabel: old.roleLabel, color: old.color, userId: old.userId });
            if (!back.ok) return show(settingsMessage(back.code, old.name), { failure: true });
          }
          if (typesChanged) {
            const back = await setStaffTypes({ tenantId, staffId: target, typeIds: before ?? existingTypeIds });
            if (!back.ok) return show(settingsMessage(back.code, old.name), { failure: true });
          }
          show(SETTINGS_SAVED.undone);
        },
      });
    } catch {
      setFormError(settingsMessage("failed"));
    } finally {
      setSaving(false);
    }
  }

  const nameErr = errors.name;
  const labelErr = errors.roleLabel;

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
          <DialogTitle>{existing ? `Edit ${existing.name}` : "Add a person"}</DialogTitle>
          <DialogDescription id={`${ids}-desc`}>Their name and colour show on the calendar. The role label is for you and your team.</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="flex flex-col gap-4">
          <Field id={`${ids}-name`} label="Name" error={nameErr}>
            <Input
              id={`${ids}-name`}
              name="name"
              value={draft.name}
              maxLength={STAFF_NAME_MAX + 20}
              autoComplete="off"
              className="h-11"
              aria-invalid={nameErr ? true : undefined}
              aria-describedby={describedBy(`${ids}-name`, undefined, nameErr)}
              onChange={(e) => set("name", e.target.value)}
            />
          </Field>
          <Field id={`${ids}-label`} label="Role label (optional)" hint="For example Manager, Stylist or Front desk." error={labelErr}>
            <Input
              id={`${ids}-label`}
              name="roleLabel"
              value={draft.roleLabel}
              maxLength={STAFF_LABEL_MAX + 20}
              autoComplete="off"
              className="h-11"
              aria-invalid={labelErr ? true : undefined}
              aria-describedby={describedBy(`${ids}-label`, "hint", labelErr)}
              onChange={(e) => set("roleLabel", e.target.value)}
            />
          </Field>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Colour</legend>
            <div className="flex flex-wrap gap-2">
              {STAFF_COLORS.map((c: StaffColor) => (
                <label
                  key={c}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border bg-background px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring"
                >
                  <input type="radio" name={`${ids}-color`} value={c} checked={draft.color === c} onChange={() => set("color", c)} className="sr-only" />
                  <span aria-hidden="true" className={`size-3 rounded-full ${COLOR_CLASS[c]}`} />
                  {COLOR_LABEL[c]}
                </label>
              ))}
            </div>
          </fieldset>

          <Field
            id={`${ids}-user`}
            label="Team member (optional)"
            hint={members === null ? "The team list could not be loaded, so linking is unavailable right now." : "Link this person to someone who signs in to oiee."}
          >
            <select
              id={`${ids}-user`}
              name="userId"
              className={selectClass}
              value={draft.userId}
              disabled={members === null}
              aria-describedby={describedBy(`${ids}-user`, "hint", undefined)}
              onChange={(e) => set("userId", e.target.value)}
            >
              <option value="">Not linked</option>
              {memberOptions.map((m) => (
                <option key={m.userId} value={m.userId} disabled={linkedElsewhere.has(m.userId)}>
                  {m.name} ({m.email}){linkedElsewhere.has(m.userId) ? ", already linked" : ""}
                </option>
              ))}
              {members === null && existing?.userId && <option value={existing.userId}>A team member</option>}
            </select>
          </Field>

          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium">Visit types they do</legend>
            {shownTypes.length === 0 ? (
              <p className="text-sm text-muted-foreground">Add a visit type first. Until then this person can do every visit type you add.</p>
            ) : (
              <>
                <div className="flex flex-col">
                  {shownTypes.map((t) => (
                    <Label key={t.id} className="min-h-11 cursor-pointer gap-3 font-normal">
                      <input
                        type="checkbox"
                        className="size-5 shrink-0 accent-primary"
                        checked={draft.typeIds.includes(t.id)}
                        onChange={(e) => toggleType(t.id, e.target.checked)}
                      />
                      <span className="break-words">
                        {t.name}
                        {!t.active ? " (turned off)" : ""}
                      </span>
                    </Label>
                  ))}
                </div>
                <p className="text-sm text-muted-foreground">Leave all of them unticked and this person can do every visit type.</p>
              </>
            )}
          </fieldset>

          {formError && (
            <p role="alert" className="rounded-md border border-destructive/40 bg-danger-soft p-3 text-sm text-foreground" data-testid="person-error">
              {formError}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-11" disabled={saving}>
              {saving ? "Saving" : existing ? "Save changes" : "Add person"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
