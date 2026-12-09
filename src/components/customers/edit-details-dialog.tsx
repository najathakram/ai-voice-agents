"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { normalizePhone } from "@/lib/format";
import { saveContact } from "@/modules/customers/actions";
import { useCustomerActions } from "./context";
import { EDIT_DETAILS_BUTTON_ID, restoreFocusTo } from "./focus";
import type { DetailVM } from "./model";

type Field = "name" | "phone" | "email" | "address";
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
  onMerge,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  d: DetailVM;
  /** Opens the merge picker, starting from the number the person typed. */
  onMerge: (q: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby="edit-details-desc" onCloseAutoFocus={restoreFocusTo(EDIT_DETAILS_BUTTON_ID)}>
        <DialogHeader>
          <DialogTitle>Edit details</DialogTitle>
          <DialogDescription id="edit-details-desc">Name, number, email and address for this customer.</DialogDescription>
        </DialogHeader>
        <DetailsForm d={d} close={() => onOpenChange(false)} onMerge={onMerge} />
      </DialogContent>
    </Dialog>
  );
}

function DetailsForm({ d, close, onMerge }: { d: DetailVM; close: () => void; onMerge: (q: string) => void }) {
  const { perform } = useCustomerActions();
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Errors>({});
  const [phoneInUse, setPhoneInUse] = useState(false);
  const [failed, setFailed] = useState(false);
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
    setPhoneInUse(false);
    setFailed(false);
    const found = validateDetails(v);
    setErrors(found);
    const first = (["name", "phone", "email", "address"] as const).find((f) => found[f]);
    if (first) {
      formRef.current?.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus();
      return;
    }
    const previous = { contactId: d.id, name: d.name, phone: d.phoneE164, email: d.email, address: d.address };
    startTransition(async () => {
      const r = await perform(() => saveContact({ contactId: d.id, ...v }), {
        success: "Details saved.",
        undo: () => () => saveContact(previous),
        quietFail: true,
      });
      if (r.ok) return close();
      if (r.code === "phone_in_use") {
        setPhoneInUse(true);
        phoneRef.current?.focus();
      } else {
        setFailed(true);
      }
    });
  }

  const typedPhone = () => phoneRef.current?.value ?? "";

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
      <Row id="edit-name" label="Name" error={errors.name}>
        <Input id="edit-name" name="name" defaultValue={d.name ?? ""} maxLength={120} autoComplete="off" className="h-11" aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? "edit-name-error" : undefined} />
      </Row>
      <Row id="edit-phone" label="Phone" error={errors.phone}>
        <Input ref={phoneRef} id="edit-phone" name="phone" defaultValue={d.phoneE164 ? (d.phone ?? "") : ""} inputMode="tel" autoComplete="off" className="h-11" aria-invalid={errors.phone || phoneInUse ? true : undefined} aria-describedby={errors.phone ? "edit-phone-error" : phoneInUse ? "phone-in-use" : undefined} />
      </Row>
      {phoneInUse && (
        <div id="phone-in-use" role="alert" className="flex flex-col items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          <p className="font-medium">
            Another customer already has that number.{d.canMerge ? " Merge them instead." : " Ask an owner or manager to merge them."}
          </p>
          {d.canMerge && (
            <Button type="button" variant="outline" className="min-h-11 bg-background" onClick={() => onMerge(typedPhone())}>
              Merge with another customer
            </Button>
          )}
        </div>
      )}
      <Row id="edit-email" label="Email" error={errors.email}>
        <Input id="edit-email" name="email" defaultValue={d.email ?? ""} maxLength={254} inputMode="email" autoComplete="off" className="h-11" aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? "edit-email-error" : undefined} />
      </Row>
      <Row id="edit-address" label="Address">
        <Input id="edit-address" name="address" defaultValue={d.address ?? ""} maxLength={300} autoComplete="off" className="h-11" />
      </Row>
      {failed && (
        <p role="alert" className="text-sm text-danger">That did not save. Try again.</p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" className="min-h-11" onClick={close}>Cancel</Button>
        <Button type="submit" className="min-h-11" aria-disabled={pending}>{pending ? "Saving" : "Save"}</Button>
      </DialogFooter>
    </form>
  );
}
