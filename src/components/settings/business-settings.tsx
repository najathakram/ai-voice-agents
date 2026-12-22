"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useCallback, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QueueToast, type ToastState } from "@/components/today/queue-toast";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { saveBusinessSettings } from "@/modules/settings/actions";
import {
  BUSINESS_NAME_MAX,
  SAVED_MESSAGE,
  UNDONE_MESSAGE,
  VOICEMAIL_FORMAT_MESSAGE,
  businessMessage,
  normalizeVoicemail,
  voicemailForInput,
  type BusinessField,
  type BusinessValues,
} from "@/modules/settings/business";
import { timezoneOptions } from "@/modules/settings/timezones";

export interface BusinessScreenSettings {
  name: string;
  timezone: string;
  voicemailNumber: string | null;
  /** The saved number as the owner would type it, formatted on the server. */
  voicemailDisplay: string;
  timezoneLabel: string;
  updatedAt: string;
}

interface Draft {
  name: string;
  timezone: string;
  voicemail: string;
}

const NAME_HINT = "Changing the name here does not change what your receptionist says on calls yet. That follows when your receptionist is updated.";
const ZONE_HINT = "Call times, visits and reports use this time zone.";
const VOICEMAIL_HINT = "The number for your own voicemail, such as your mobile. Not the number your customers call.";

const selectClass =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring aria-invalid:border-destructive md:text-sm";

function toDraft(s: Pick<BusinessScreenSettings, "name" | "timezone" | "voicemailDisplay">): Draft {
  return { name: s.name, timezone: s.timezone, voicemail: s.voicemailDisplay };
}

type Shown = ToastState & { text: string };

/** The Business section. Owners edit; anyone else with access reads the same values and is told why they cannot change them. */
export function BusinessSettingsForm({ canEdit, settings }: { canEdit: boolean; settings: BusinessScreenSettings }) {
  if (!canEdit) return <ReadOnly settings={settings} />;
  return <Editor settings={settings} />;
}

function ReadOnly({ settings }: { settings: BusinessScreenSettings }) {
  return (
    <section aria-labelledby="business-heading" className="flex max-w-xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 id="business-heading" className="text-2xl font-semibold">Business</h1>
        <p className="text-sm text-muted-foreground">Only an owner can change business settings. Ask an owner if something needs to change.</p>
      </div>
      <dl className="flex flex-col gap-4 rounded-lg border bg-card p-4 text-sm">
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground">Business name</dt>
          <dd className="font-medium break-words" data-testid="business-name-value">{settings.name}</dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground">Time zone</dt>
          <dd className="font-medium">{settings.timezoneLabel}</dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground">Voicemail number</dt>
          <dd className="font-medium">{settings.voicemailNumber ? settings.voicemailDisplay : "Not set"}</dd>
        </div>
      </dl>
    </section>
  );
}

function Editor({ settings }: { settings: BusinessScreenSettings }) {
  const router = useRouter();
  const tenantId = useTenantStamp();
  const ids = useId();
  const [base, setBase] = useState<Draft>(() => toDraft(settings));
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings));
  // The version this screen loaded or wrote (L-025). It is only ever replaced by what a save returned or what a reload brought.
  const [version, setVersion] = useState(settings.updatedAt);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<BusinessField, string>>>({});
  const [stale, setStale] = useState(false);
  const [toast, setToast] = useState<Shown | null>(null);
  const [previous, setPrevious] = useState<BusinessValues | null>(null);
  const [seen, setSeen] = useState(settings.updatedAt);
  const [reloadRequested, setReloadRequested] = useState(false);
  const toastKey = useRef(0);

  const vm = normalizeVoicemail(draft.voicemail);
  const baseVm = normalizeVoicemail(base.voicemail);
  const dirty =
    draft.name.trim() !== base.name ||
    draft.timezone !== base.timezone ||
    !vm.ok ||
    !baseVm.ok ||
    vm.value !== baseVm.value;
  useUnsavedGuard(dirty && !saving);

  // A newer version arrives from the server: adopt it when the form is clean, or when the person asked to load the latest.
  if (settings.updatedAt !== seen) {
    setSeen(settings.updatedAt);
    if (settings.updatedAt !== version && (reloadRequested || !dirty)) {
      const next = toDraft(settings);
      setBase(next);
      setDraft(next);
      setVersion(settings.updatedAt);
      setStale(false);
      setErrors({});
      setReloadRequested(false);
    }
  }

  const showToast = useCallback((text: string, undo: boolean, kind: ToastState["kind"] = "success") => {
    toastKey.current += 1;
    setToast({ key: toastKey.current, text, message: text, undo, kind });
  }, []);

  /** Moves focus to the first field with a problem, so a keyboard or screen reader user lands on it. */
  function focusField(field: BusinessField) {
    const suffix = field === "voicemail_number" ? "vm" : field === "timezone" ? "zone" : "name";
    document.getElementById(`${ids}-${suffix}`)?.focus();
  }

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
    const field: BusinessField = key === "voicemail" ? "voicemail_number" : key;
    if (errors[field]) setErrors((e) => ({ ...e, [field]: undefined }));
  }

  async function send(values: { name: string; timezone: string; voicemailNumber: string }, undoing: boolean) {
    setSaving(true);
    try {
      const result = await saveBusinessSettings({ tenantId, ...values, expectedUpdatedAt: version });
      if (result.ok) {
        const saved = normalizeVoicemail(values.voicemailNumber);
        const next: Draft = { name: values.name.trim(), timezone: values.timezone, voicemail: saved.ok ? voicemailForInput(saved.value) : values.voicemailNumber };
        setBase(next);
        setDraft(next);
        setVersion(result.updatedAt);
        setErrors({});
        setStale(false);
        if (undoing) {
          setPrevious(null);
          showToast(UNDONE_MESSAGE, false);
        } else if (result.changed.length === 0) {
          setPrevious(null);
          showToast("Nothing was different, so nothing changed.", false);
        } else {
          setPrevious(result.previous);
          showToast(SAVED_MESSAGE, true);
        }
        return;
      }
      if (result.code === "stale") {
        setStale(true);
        return;
      }
      if (result.code === "invalid" && result.field) {
        setErrors({ [result.field]: businessMessage("invalid", result.field) });
        focusField(result.field);
        return;
      }
      showToast(businessMessage(result.code, result.field), false, "failure");
    } catch {
      showToast(businessMessage("failed"), false, "failure");
    } finally {
      setSaving(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !dirty) return;
    const found: Partial<Record<BusinessField, string>> = {};
    if (draft.name.trim() === "") found.name = businessMessage("invalid", "name");
    if (!vm.ok) found.voicemail_number = VOICEMAIL_FORMAT_MESSAGE;
    if (Object.keys(found).length > 0) {
      setErrors(found);
      focusField(found.name ? "name" : "voicemail_number");
      return;
    }
    await send({ name: draft.name, timezone: draft.timezone, voicemailNumber: vm.ok ? (vm.value ?? "") : "" }, false);
  }

  async function onUndo() {
    if (!previous || saving) return;
    const p = previous;
    setToast(null);
    await send({ name: p.name, timezone: p.timezone, voicemailNumber: p.voicemailNumber ?? "" }, true);
  }

  function loadLatest() {
    setReloadRequested(true);
    router.refresh();
  }

  const nameErr = errors.name;
  const zoneErr = errors.timezone;
  const vmErr = errors.voicemail_number;

  return (
    <section aria-labelledby="business-heading" className="flex max-w-xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 id="business-heading" className="text-2xl font-semibold">Business</h1>
        <p className="text-sm text-muted-foreground">The name, time zone and voicemail number for your business.</p>
      </div>

      {stale && (
        <div role="alert" className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-card p-4 text-sm" data-testid="business-stale">
          <p>{businessMessage("stale")}</p>
          <div>
            <Button type="button" variant="outline" className="min-h-11" onClick={loadLatest}>
              Load latest
            </Button>
          </div>
        </div>
      )}

      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-name`}>Business name</Label>
          <Input
            id={`${ids}-name`}
            name="name"
            value={draft.name}
            maxLength={BUSINESS_NAME_MAX}
            autoComplete="organization"
            className="h-11"
            aria-invalid={nameErr ? true : undefined}
            aria-describedby={`${ids}-name-hint${nameErr ? ` ${ids}-name-err` : ""}`}
            onChange={(e) => set("name", e.target.value)}
          />
          <p id={`${ids}-name-hint`} className="text-sm text-muted-foreground">{NAME_HINT}</p>
          {nameErr && <p id={`${ids}-name-err`} className="text-sm text-destructive">{nameErr}</p>}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-zone`}>Time zone</Label>
          <select
            id={`${ids}-zone`}
            name="timezone"
            value={draft.timezone}
            className={selectClass}
            aria-invalid={zoneErr ? true : undefined}
            aria-describedby={`${ids}-zone-hint${zoneErr ? ` ${ids}-zone-err` : ""}`}
            onChange={(e) => set("timezone", e.target.value)}
          >
            {timezoneOptions(base.timezone).map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
          <p id={`${ids}-zone-hint`} className="text-sm text-muted-foreground">{ZONE_HINT}</p>
          {zoneErr && <p id={`${ids}-zone-err`} className="text-sm text-destructive">{zoneErr}</p>}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-vm`}>Voicemail number</Label>
          <Input
            id={`${ids}-vm`}
            name="voicemail"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            value={draft.voicemail}
            placeholder="(512) 555-0142"
            maxLength={40}
            className="h-11"
            aria-invalid={vmErr ? true : undefined}
            aria-describedby={`${ids}-vm-hint${vmErr ? ` ${ids}-vm-err` : ""}`}
            onChange={(e) => set("voicemail", e.target.value)}
          />
          <p id={`${ids}-vm-hint`} className="text-sm text-muted-foreground">{VOICEMAIL_HINT}</p>
          {vmErr && <p id={`${ids}-vm-err`} className="text-sm text-destructive">{vmErr}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="min-h-11" disabled={!dirty || saving}>
            {saving ? "Saving" : "Save changes"}
          </Button>
          {!dirty && !saving && <span className="text-sm text-muted-foreground">Nothing to save yet.</span>}
        </div>
      </form>

      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6">
        {toast && (
          <QueueToast
            key={toast.key}
            toast={{ key: toast.key, message: toast.text, undo: toast.undo, kind: toast.kind }}
            onUndo={onUndo}
            onDismiss={() => setToast(null)}
          />
        )}
      </div>
    </section>
  );
}
