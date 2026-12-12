"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { inviteFirstOwner, setTenantStatus } from "@/modules/platform/actions";
import { platformMessage, statusChange, type TenantStatus } from "@/modules/platform/model";

/** Suspend or Resume with a confirm dialog, and the first owner invitation while the business has no owner. One status region. */
export function TenantControls({ tenantId, name, status, hasOwner }: { tenantId: string; name: string; status: TenantStatus; hasOwner: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const change = statusChange(status);

  function say(text: string, isFailure = false) {
    setMessage(text);
    setFailed(isFailure);
  }

  async function confirm() {
    if (busy || !change) return;
    setBusy(true);
    try {
      const r = await setTenantStatus({ tenantId, to: change.to, expected: status });
      setOpen(false);
      if (!r.ok) {
        say(platformMessage(r.code), true);
        if (r.code === "stale" || r.code === "forbidden") router.refresh();
        return;
      }
      say(r.status === "suspended" ? `${name} is suspended.` : `${name} is active again.`);
      router.refresh();
    } catch {
      setOpen(false);
      say(platformMessage("failed"), true);
    } finally {
      setBusy(false);
    }
  }

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const r = await inviteFirstOwner({ tenantId, ownerEmail });
      if (!r.ok) return say(platformMessage(r.code), true);
      setOwnerEmail("");
      say(r.emailState === "sent" ? "Invitation sent." : "Invitation saved, but the email may not have gone out. Check Open invitations later.");
      router.refresh();
    } catch {
      say(platformMessage("failed"), true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {change && (
        <div className="flex flex-col gap-2">
          <Button
            ref={trigger}
            type="button"
            variant={change.to === "suspended" ? "destructive" : "default"}
            className="min-h-11 self-start"
            disabled={busy}
            onClick={() => setOpen(true)}
          >
            {change.verb}
          </Button>
        </div>
      )}
      {!hasOwner && (
        <form onSubmit={invite} className="flex max-w-md flex-col gap-3 border-t pt-4" noValidate>
          <h2 className="text-base font-semibold">Invite the first owner</h2>
          <div className="grid gap-2">
            <Label htmlFor="first-owner">First owner email</Label>
            <Input id="first-owner" type="email" autoComplete="off" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} className="h-11 text-base md:text-sm" />
          </div>
          <Button type="submit" variant="outline" className="min-h-11 self-start" disabled={busy}>
            Send invitation
          </Button>
        </form>
      )}
      <p role="status" className={failed ? "min-h-5 text-sm text-destructive" : "min-h-5 text-sm"}>
        {message}
      </p>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {change?.verb} {name}?
            </DialogTitle>
            <DialogDescription>{change?.confirm}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant={change?.to === "suspended" ? "destructive" : "default"} className="min-h-11" disabled={busy} onClick={confirm}>
              {change?.verb}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
