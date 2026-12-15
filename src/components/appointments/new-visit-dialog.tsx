"use client";

import { useEffect, useId, useRef, useState } from "react";
import { customerChoices, freeTimes } from "@/app/(app)/appointments/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { normalizePhone } from "@/lib/format";
import type { AppointmentTypeRow, StaffRow } from "@/modules/scheduling/types";
import { clockLabel, NEW_VISIT_BUTTON_ID } from "./model";
import { numberSavedAs, SCREEN } from "./words";

/** `contactId` is "new" for someone who is not a customer yet: the screen saves `name` and `phone` first. */
export interface NewVisitInput {
  contactId: string;
  name: string;
  phone: string;
  siteAddress: string;
  notes: string;
  staffId: string;
  appointmentTypeId: string;
  startsAt: string;
  /** The customer the person said yes to ("Book for X?"); the server only counts it when it is who holds the number. */
  confirmId?: string;
}

/** A number already saved: who holds it (the name is null when they have none). The next press books for them. */
export interface NumberHolder {
  contactId: string;
  name: string | null;
}

type Customers = { kind: "loading" } | { kind: "error" } | { kind: "ready"; list: Array<{ id: string; label: string }> };
type Times = { kind: "loading" } | { kind: "error" } | { kind: "ready"; slots: string[]; externalUnavailable: boolean };

const NEW = "new";
const SELECT = "h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring sm:max-w-xs";

/** "New visit": a customer, a type, a person and a free time. The screen holds then confirms; this only collects the four choices. */
export function NewVisitDialog({
  types,
  staff,
  timeZone,
  defaultDay,
  busy,
  onBook,
  onClose,
}: {
  types: AppointmentTypeRow[];
  staff: StaffRow[];
  timeZone: string;
  defaultDay: string;
  busy: boolean;
  onBook: (input: NewVisitInput) => Promise<boolean | NumberHolder>;
  onClose: () => void;
}) {
  const id = useId();
  const [customers, setCustomers] = useState<Customers>({ kind: "loading" });
  const [contactId, setContactId] = useState("");
  const [typeId, setTypeId] = useState("");
  const [staffId, setStaffId] = useState("");
  const [day, setDay] = useState(defaultDay);
  const [times, setTimes] = useState<Times>({ kind: "loading" });
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [phoneError, setPhoneError] = useState(false);
  const [holder, setHolder] = useState<NumberHolder | null>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const isNew = contactId === NEW;

  useEffect(() => {
    let live = true;
    customerChoices()
      .then((r) => live && setCustomers(r.ok ? { kind: "ready", list: r.customers } : { kind: "error" }))
      .catch(() => live && setCustomers({ kind: "error" }));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!typeId || !staffId) return;
    let live = true;
    freeTimes({ staffId, appointmentTypeId: typeId, day })
      .then((r) => live && setTimes(r.ok ? { kind: "ready", slots: r.slots, externalUnavailable: r.externalUnavailable } : { kind: "error" }))
      .catch(() => live && setTimes({ kind: "error" }));
    return () => {
      live = false;
    };
  }, [typeId, staffId, day]);

  // A new choice of type, person or day clears the time picked for the old one.
  const changed = (set: () => void) => {
    set();
    setPicked(null);
    setTimes({ kind: "loading" });
  };
  const asking = typeId !== "" && staffId !== "";
  const ready = contactId !== "" && (!isNew || phone.trim() !== "") && typeId !== "" && staffId !== "" && picked !== null;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        data-testid="new-visit-dialog"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          document.getElementById(NEW_VISIT_BUTTON_ID)?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{SCREEN.newVisitTitle}</DialogTitle>
          <DialogDescription>{SCREEN.newVisitHelp}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-customer`} className="text-sm font-medium">
            {SCREEN.customerLabel}
          </label>
          <select id={`${id}-customer`} className={SELECT} value={contactId} onChange={(e) => { setContactId(e.target.value); setHolder(null); }} aria-busy={customers.kind === "loading"}>
            <option value="">{SCREEN.chooseOne}</option>
            <option value={NEW}>{SCREEN.someoneNew}</option>
            {customers.kind === "ready" && customers.list.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          {customers.kind === "loading" && <p role="status" className="text-sm text-muted-foreground">{SCREEN.customersLoading}</p>}
          {customers.kind === "ready" && customers.list.length >= 200 && <p className="text-sm text-muted-foreground">{SCREEN.customersCapped}</p>}
          {customers.kind === "error" && <p className="text-sm text-danger">{SCREEN.customersError}</p>}
          {customers.kind === "ready" && customers.list.length === 0 && <p className="text-sm text-muted-foreground">{SCREEN.noCustomers}</p>}
        </div>
        {isNew && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-name`} className="text-sm font-medium">
                {SCREEN.nameLabel}
              </label>
              <Input id={`${id}-name`} value={name} maxLength={120} autoComplete="off" className="h-11" onChange={(e) => { setName(e.target.value); setHolder(null); }} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-phone`} className="text-sm font-medium">
                {SCREEN.phoneLabel}
              </label>
              <Input
                id={`${id}-phone`}
                ref={phoneRef}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                value={phone}
                aria-invalid={phoneError}
                aria-describedby={phoneError ? `${id}-phone-error` : undefined}
                className="h-11"
                onChange={(e) => {
                  setPhone(e.target.value);
                  setPhoneError(false);
                  setHolder(null);
                }}
              />
              {phoneError && (
                <p id={`${id}-phone-error`} role="alert" className="text-sm text-danger">
                  {SCREEN.invalidPhone}
                </p>
              )}
            </div>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-type`} className="text-sm font-medium">
              {SCREEN.typeLabel}
            </label>
            <select id={`${id}-type`} className={SELECT} value={typeId} onChange={(e) => changed(() => setTypeId(e.target.value))}>
              <option value="">{SCREEN.chooseOne}</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-staff`} className="text-sm font-medium">
              {SCREEN.withLabel}
            </label>
            <select id={`${id}-staff`} className={SELECT} value={staffId} onChange={(e) => changed(() => setStaffId(e.target.value))}>
              <option value="">{SCREEN.chooseOne}</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-date`} className="text-sm font-medium">
            {SCREEN.pickDate}
          </label>
          <Input
            id={`${id}-date`}
            type="date"
            value={day}
            className="h-11 sm:max-w-xs"
            onChange={(e) => e.target.value && changed(() => setDay(e.target.value))}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-address`} className="text-sm font-medium">
              {SCREEN.addressLabel}
            </label>
            <Input id={`${id}-address`} value={address} maxLength={300} autoComplete="off" className="h-11" onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-notes`} className="text-sm font-medium">
              {SCREEN.notesLabel}
            </label>
            <Textarea id={`${id}-notes`} value={notes} maxLength={1000} rows={2} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
        <fieldset className="flex min-h-24 flex-col gap-2" aria-busy={asking && times.kind === "loading"}>
          <legend className="mb-1 text-sm font-medium">{SCREEN.freeTimes}</legend>
          <div aria-live="polite" className="flex flex-col gap-2">
            {asking && times.kind === "loading" && <p className="text-sm text-muted-foreground">{SCREEN.loadingTimes}</p>}
            {asking && times.kind === "error" && <p className="text-sm text-danger">{SCREEN.freeTimesError}</p>}
            {asking && times.kind === "ready" && times.slots.length === 0 && <p className="text-sm text-muted-foreground">{SCREEN.noFreeTimes}</p>}
          </div>
          {asking && times.kind === "ready" && times.slots.length > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {times.slots.map((s) => (
                <label
                  key={s}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring"
                >
                  <input type="radio" name="new-visit-time" value={s} checked={picked === s} onChange={() => setPicked(s)} className="size-4 accent-primary" />
                  <span className="tabular">{clockLabel(s, timeZone)}</span>
                </label>
              ))}
            </div>
          )}
          {asking && times.kind === "ready" && times.externalUnavailable && <p className="text-sm text-muted-foreground">{SCREEN.googleDidNotAnswerSlots}</p>}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" className="min-h-11" onClick={onClose}>
            {SCREEN.cancel}
          </Button>
          <p role="status" className="text-sm font-medium sm:mr-auto sm:self-center">
            {holder ? numberSavedAs(holder.name) : ""}
          </p>
          {!ready && (
            <p id={`${id}-hint`} className="text-sm text-muted-foreground sm:mr-auto sm:self-center">
              {SCREEN.pickEverything}
            </p>
          )}
          <Button
            className="min-h-11"
            disabled={!ready || busy}
            aria-describedby={ready ? undefined : `${id}-hint`}
            onClick={async () => {
              if (!picked) return;
              if (isNew && !normalizePhone(phone)) {
                setPhoneError(true);
                phoneRef.current?.focus();
                return;
              }
              const r = await onBook({ contactId, name, phone, siteAddress: address, notes, staffId, appointmentTypeId: typeId, startsAt: picked, ...(holder ? { confirmId: holder.contactId } : {}) });
              if (typeof r === "object") setHolder(r);
            }}
          >
            {SCREEN.bookVisit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
