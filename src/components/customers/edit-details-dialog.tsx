"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { normalizePhone } from "@/lib/format";
import { saveContact } from "@/modules/customers/actions";
import { useCustomerActions } from "./context";
import { ADD_CUSTOMER_BUTTON_ID, EDIT_DETAILS_BUTTON_ID, restoreFocusTo } from "./focus";
import { type LoadedState, useLoadedVersion } from "./loaded-version";
import { customersHref } from "./href";
import { failureMessage } from "./messages";
import type { DetailVM } from "./model";
import { SavedNow } from "./saved-now";

/** What the form edits: an open customer, or (with `creating`) an empty one. */
export type EditTarget = Pick<DetailVM, "id" | "name" | "phoneE164" | "phone" | "email" | "address" | "version" | "canMerge">;

type Field = "name" | "phone" | "email" | "address";
/** What is typed in the four boxes, as typed, and the version (and saved values) that text was loaded against. */
export type DetailsDraft = Record<Field, string> & { loaded: LoadedState };
type Errors = Partial<Record<Field, string>>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Inline validation, same words the server-side checks lead to. */
export function validateDetails(v: { name: string; phone: string; email: string; address: string }): Errors {
  const errors: Errors = {};
  const phone = v.phone.trim();
  if (!v.name.trim() && !phone) errors.name = "Enter a name";
  if (phone && !normalizePhone(phone)) {
    const digits = phone.replace(/\D/g, "");
    errors.phone = digits.length < 10 && !phone.startsWith("+") ? "That number is too short" : "Check that number. It does not look right.";
  }
  if (v.email.trim() && !EMAIL.test(v.email.trim())) errors.email = "Enter an email like name@example.com";
  return errors;
}

function Row({ id, label, error, children }: { id: string; label: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      {children}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function EditDetailsDialog({
  open,
  onOpenChange,
  d,
  draft,
  onMerge,
  creating = false,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  d: EditTarget;
  /** Values to start from instead of the saved ones: what was typed before going off to merge and coming back. */
  draft: DetailsDraft | null;
  /** Opens the merge picker, starting from the number the person typed, and hands over everything typed so far. */
  onMerge: (q: string, typed: DetailsDraft) => void;
  /** A new customer instead of an open one: no id, no merge, and `onCreated` gets the new id. */
  creating?: boolean;
  onCreated?: (contactId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby="edit-details-desc" onCloseAutoFocus={restoreFocusTo(creating ? ADD_CUSTOMER_BUTTON_ID : EDIT_DETAILS_BUTTON_ID)}>
        <DialogHeader>
          <DialogTitle>{creating ? "Add customer" : "Edit details"}</DialogTitle>
          <DialogDescription id="edit-details-desc">
            {creating ? "Name, number, email and address for the new customer. A name or a number is enough." : "Name, number, email and address for this customer."}
          </DialogDescription>
        </DialogHeader>
        <DetailsForm d={d} draft={draft} close={() => onOpenChange(false)} onMerge={onMerge} creating={creating} onCreated={onCreated} />
      </DialogContent>
    </Dialog>
  );
}

function DetailsForm({
  d,
  draft,
  close,
  onMerge,
  creating,
  onCreated,
}: {
  d: EditTarget;
  draft: DetailsDraft | null;
  close: () => void;
  onMerge: (q: string, typed: DetailsDraft) => void;
  creating: boolean;
  onCreated?: (contactId: string) => void;
}) {
  const { perform } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Errors>({});
  const [phoneInUse, setPhoneInUse] = useState<{ kept: string | null; keptId: string | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  // A newer version is adopted only after this form's own save, or when what it edits is unchanged (a note, a call).
  // A form that returns from the merge picker carries the version its text was typed against, never the current one.
  const version = useLoadedVersion(d.version, JSON.stringify([d.name ?? "", d.phoneE164 ?? "", d.email ?? "", d.address ?? ""]), undefined, draft?.loaded);
  const formRef = useRef<HTMLFormElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const data = new FormData(e.currentTarget);
    const v = {
      name: String(data.get("name") ?? ""),
      phone: String(data.get("phone") ?? ""),
      email: String(data.get("email") ?? ""),
      address: String(data.get("address") ?? ""),
    };
    setPhoneInUse(null);
    setFailed(null);
    const found = validateDetails(v);
    setErrors(found);
    const first = (["name", "phone", "email", "address"] as const).find((f) => found[f]);
    if (first) {
      formRef.current?.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus();
      return;
    }
    const expectedVersion = creating ? null : conflict ? d.version : version.loaded;
    if (conflict) version.acknowledge();
    setConflict(false);
    const previous = { contactId: d.id, name: d.name, phone: d.phoneE164, email: d.email, address: d.address };
    startTransition(async () => {
      const r = await perform(() => saveContact({ tenantId, contactId: creating ? null : d.id, ...v, expectedVersion }), {
        success: creating ? "Customer added." : "Details saved.",
        // Nothing to put back for a new customer: Undo of an add would be a delete, which has its own confirmation.
        undo: creating ? undefined : () => () => saveContact({ tenantId, ...previous }),
        quietFail: true,
      });
      if (r.ok && creating) {
        close();
        return onCreated?.(r.contactId);
      }
      if (r.ok) {
        version.adopt(r.version, JSON.stringify([v.name.trim(), normalizePhone(v.phone) ?? "", v.email.trim(), v.address.trim()]));
        return close();
      }
      if (r.code === "phone_in_use") {
        setPhoneInUse({ kept: r.kept ?? null, keptId: r.keptId ?? null });
        phoneRef.current?.focus();
      } else {
        setFailed(failureMessage(r.code));
        setConflict(r.code === "conflict");
      }
    });
  }

  function typed(): DetailsDraft {
    const data = formRef.current ? new FormData(formRef.current) : null;
    const get = (f: Field) => String(data?.get(f) ?? "");
    return { name: get("name"), phone: get("phone"), email: get("email"), address: get("address"), loaded: version.state };
  }

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
      <Row id="edit-name" label="Name" error={errors.name}>
        <Input id="edit-name" name="name" defaultValue={draft ? draft.name : (d.name ?? "")} maxLength={120} autoComplete="off" className="h-11" aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? "edit-name-error" : undefined} />
      </Row>
      <Row id="edit-phone" label="Phone" error={errors.phone}>
        <Input ref={phoneRef} id="edit-phone" name="phone" defaultValue={draft ? draft.phone : d.phoneE164 ? (d.phone ?? "") : ""} inputMode="tel" autoComplete="off" className="h-11" aria-invalid={errors.phone || phoneInUse ? true : undefined} aria-describedby={errors.phone ? "edit-phone-error" : phoneInUse ? "phone-in-use" : undefined} />
      </Row>
      {phoneInUse && (
        <div id="phone-in-use" role="alert" className="flex flex-col items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          <p className="font-medium">
            {phoneInUse.kept ? `${phoneInUse.kept} already has that number.` : "Another customer already has that number."}
            {creating ? "" : d.canMerge ? " Merge them instead." : " Ask an owner or manager to merge them."}
          </p>
          {creating && phoneInUse.keptId && (
            <Link href={customersHref({ filter: "all", c: phoneInUse.keptId })} onClick={close} className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Open {phoneInUse.kept ?? "that customer"}
            </Link>
          )}
          {!creating && d.canMerge && (
            <Button type="button" variant="outline" className="min-h-11 bg-background" onClick={() => onMerge(phoneRef.current?.value ?? "", typed())}>
              Merge with another customer
            </Button>
          )}
        </div>
      )}
      <Row id="edit-email" label="Email" error={errors.email}>
        <Input id="edit-email" name="email" defaultValue={draft ? draft.email : (d.email ?? "")} maxLength={254} inputMode="email" autoComplete="off" className="h-11" aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? "edit-email-error" : undefined} />
      </Row>
      <Row id="edit-address" label="Address">
        <Input id="edit-address" name="address" defaultValue={draft ? draft.address : (d.address ?? "")} maxLength={300} autoComplete="off" className="h-11" />
      </Row>
      {failed && (
        <p role="alert" className="text-sm text-danger">{failed}</p>
      )}
      {conflict && (
        <SavedNow
          rows={[
            { label: "Name", value: d.name },
            { label: "Phone", value: d.phone },
            { label: "Email", value: d.email },
            { label: "Address", value: d.address },
          ]}
        />
      )}
      <DialogFooter>
        <Button type="button" variant="outline" className="min-h-11" onClick={close}>Cancel</Button>
        <Button type="submit" className="min-h-11" aria-disabled={pending}>{pending ? "Saving" : "Save"}</Button>
      </DialogFooter>
    </form>
  );
}
