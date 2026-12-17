"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { inviteFirstOwner, revokeFirstOwnerInvitation, setTenantStatus } from "@/modules/platform/actions";
import { ACTIVATE, platformMessage, statusChange, type TenantStatus } from "@/modules/platform/model";

type Change = { to: "suspended" | "active"; verb: string; confirm: string };
/** What the one confirm dialog is asking: a status change, or withdrawing one open first owner invitation. */
type Ask = { change: Change } | { revoke: { id: string; email: string } };

/** Activate, Suspend or Resume, and the first owner invitations while the business has no owner, each behind one confirm dialog. One status region. */
export function TenantControls({
  tenantId,
  name,
  status,
  hasOwner,
  firstOwnerInvitations,
  stillToDo,
}: {
  tenantId: string;
  name: string;
  status: TenantStatus;
  hasOwner: boolean;
  firstOwnerInvitations: { id: string; email: string }[];
  /** Go-live steps not done yet; named in the Activate confirm. */
  stillToDo?: string[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState("");
  const trigger = useRef<HTMLElement | null>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  // Set when a withdraw worked or was stale (the page refreshes): its button is still there when the dialog closes, but the refresh removes it.
  const withdrawn = useRef(false);
  const other = statusChange(status);
  const changeButton = (c: Change) => (
    <Button
      key={c.verb}
      type="button"
      variant={c.to === "suspended" ? "destructive" : "default"}
      className="min-h-11"
      disabled={busy}
      onClick={(e) => {
        trigger.current = e.currentTarget;
        setAsk({ change: c });
        setOpen(true);
      }}
    >
      {c.verb}
    </Button>
  );

  function say(text: string, isFailure = false) {
    setMessage(text);
    setFailed(isFailure);
  }

  async function confirm() {
    if (busy || !ask) return;
    setBusy(true);
    try {
      if ("revoke" in ask) {
        const r = await revokeFirstOwnerInvitation({ tenantId, invitationId: ask.revoke.id });
        withdrawn.current = r.ok || r.code === "stale";
        setOpen(false);
        if (!r.ok) {
          say(platformMessage(r.code), true);
          if (r.code === "stale" || r.code === "forbidden") router.refresh();
          return;
        }
        say("Invitation withdrawn.");
        router.refresh();
        return;
      }
      const r = await setTenantStatus({ tenantId, to: ask.change.to, expected: status });
      setOpen(false);
      if (!r.ok) {
        say(platformMessage(r.code), true);
        if (r.code === "stale" || r.code === "forbidden") router.refresh();
        return;
      }
      say(r.status === "suspended" ? `${name} is suspended.` : r.previousStatus === "suspended" ? `${name} is active again.` : `${name} is active.`);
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
      {status === "onboarding" && <div className="flex flex-wrap gap-2">{changeButton(ACTIVATE)}</div>}
      {!hasOwner && firstOwnerInvitations.length > 0 && (
        <div className="flex max-w-md flex-col gap-2 border-t pt-4">
          <h2 className="text-base font-semibold">Open first owner invitations</h2>
          <p className="text-sm text-muted-foreground">Anyone who signs in with one of these addresses can join as owner. Withdraw one sent to the wrong address.</p>
          <ul className="flex flex-col gap-2">
            {firstOwnerInvitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-all text-sm">{i.email}</span>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={busy}
                  aria-label={`Withdraw the invitation to ${i.email}`}
                  onClick={(e) => {
                    trigger.current = e.currentTarget;
                    setAsk({ revoke: i });
                    setOpen(true);
                  }}
                >
                  Withdraw
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!hasOwner && (
        <form onSubmit={invite} className="flex max-w-md flex-col gap-3 border-t pt-4" noValidate>
          <h2 className="text-base font-semibold">Invite the first owner</h2>
          <div className="grid gap-2">
            <Label htmlFor="first-owner">First owner email</Label>
            <Input id="first-owner" ref={emailInput} type="email" autoComplete="off" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} className="h-11 text-base md:text-sm" />
          </div>
          <Button type="submit" variant="outline" className="min-h-11 self-start" disabled={busy}>
            Send invitation
          </Button>
        </form>
      )}
      {other && (
        <div className="flex flex-col gap-2 border-t pt-4">
          <h2 className="text-base font-semibold">More</h2>
          <div className="flex flex-wrap gap-2">{changeButton(other)}</div>
        </div>
      )}
      <p role="status" className={failed ? "min-h-5 text-sm text-destructive" : "min-h-5 text-sm"}>
        {message}
      </p>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            // A withdrawn invitation's button is gone after the refresh: go to the invitation form instead.
            (!withdrawn.current && trigger.current?.isConnected ? trigger.current : emailInput.current)?.focus();
            withdrawn.current = false;
          }}
        >
          <DialogHeader>
            <DialogTitle>{ask && ("revoke" in ask ? "Withdraw this invitation?" : `${ask.change.verb} ${name}?`)}</DialogTitle>
            <DialogDescription>
              {ask && ("revoke" in ask ? `${ask.revoke.email} will no longer be able to join ${name} as owner.` : ask.change.confirm)}
              {ask && "change" in ask && ask.change.to === "active" && status === "onboarding" && stillToDo && stillToDo.length > 0 && (
                <span className="mt-2 block">Still to do: {stillToDo.join(", ")}.</span>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant={ask && ("revoke" in ask || ask.change.to === "suspended") ? "destructive" : "default"}
              className="min-h-11"
              disabled={busy}
              onClick={confirm}
            >
              {ask && ("revoke" in ask ? "Withdraw" : ask.change.verb)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
