"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useCallback, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QueueToast, type ToastState } from "@/components/today/queue-toast";
import { cancelInvitation, changeMemberRole, inviteMember, removeMember, resendInvitation, restoreMember } from "@/modules/team/actions";
import {
  INVITES_UNPAID_TEXT,
  INVITE_SAVED,
  ROLE_OPTIONS,
  roleLabel,
  roleWithArticle,
  sendStateText,
  soleOwnerId,
  teamMessage,
  type TeamFailCode,
  type TeamMember,
} from "@/modules/team/model";
import type { InvitationView } from "@/modules/team/queries";
import type { MemberRole } from "@/modules/tenancy/model";

const selectClass =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive md:text-sm";

type Shown = ToastState & { text: string };
const first = (name: string) => name.split(" ")[0] || name;

/** The Team section. Owners invite, change roles and remove; managers read the same list and are told why they cannot change it. */
export function TeamScreen({ canEdit, members, invitations, invitesHeld = false }: { canEdit: boolean; members: TeamMember[]; invitations: InvitationView[]; invitesHeld?: boolean }) {
  const router = useRouter();
  const tenantId = useTenantStamp();
  const [toast, setToast] = useState<Shown | null>(null);
  const toastKey = useRef(0);
  const undoRef = useRef<(() => Promise<void>) | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [shownRole, setShownRole] = useState<Record<string, MemberRole>>({});
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  /** An owner about to step down from owner (the one change nobody else can undo for them). */
  const [stepping, setStepping] = useState<{ member: TeamMember; role: MemberRole } | null>(null);
  const inviteButton = useRef<HTMLButtonElement>(null);

  const active = members.filter((m) => m.active);
  const sole = soleOwnerId(members);

  const show = useCallback((text: string, opts: { undo?: () => Promise<void>; failure?: boolean } = {}) => {
    toastKey.current += 1;
    undoRef.current = opts.undo ?? null;
    setToast({ key: toastKey.current, text, message: text, undo: Boolean(opts.undo), kind: opts.failure ? "failure" : "success" });
  }, []);

  function failed(code: TeamFailCode) {
    show(teamMessage(code), { failure: true });
    if (code === "stale" || code === "invite_closed" || code === "forbidden") router.refresh();
  }

  async function setRole(m: TeamMember, role: MemberRole) {
    if (busy || role === m.role) return;
    setStepping(null);
    setBusy(m.userId);
    setShownRole((s) => ({ ...s, [m.userId]: role }));
    try {
      const r = await changeMemberRole({ tenantId, userId: m.userId, role, expectedRole: m.role });
      if (!r.ok) return failed(r.code);
      // Someone who just stopped being an owner can no longer change roles, so a button that would undo it cannot work.
      if (m.isMe && role !== "owner") {
        show(`You are now ${roleLabel(role).toLowerCase()}. Only an owner can make you an owner again.`);
        router.refresh();
        return;
      }
      show(`${first(m.name)} is now ${roleLabel(role).toLowerCase()}.`, {
        undo: async () => {
          const back = await changeMemberRole({ tenantId, userId: m.userId, role: r.previousRole, expectedRole: role });
          if (back.ok) show(`${first(m.name)} is ${roleLabel(r.previousRole).toLowerCase()} again.`);
          else failed(back.code);
        },
      });
    } catch {
      show(teamMessage("failed"), { failure: true });
    } finally {
      setShownRole((s) => {
        const next = { ...s };
        delete next[m.userId];
        return next;
      });
      setBusy(null);
    }
  }

  async function confirmRemove(m: TeamMember) {
    if (busy) return;
    setBusy(m.userId);
    try {
      const r = await removeMember({ tenantId, userId: m.userId });
      setRemoving(null);
      if (!r.ok) return failed(r.code);
      if (m.isMe) {
        // They no longer have access here: no Undo, and no page they may not open.
        router.replace("/join");
        return;
      }
      show(`${first(m.name)} was removed.`, {
        undo: async () => {
          const back = await restoreMember({ tenantId, userId: m.userId, role: r.role });
          if (back.ok) show(`${first(m.name)} is back on the team.`);
          else failed(back.code);
        },
      });
    } catch {
      setRemoving(null);
      show(teamMessage("failed"), { failure: true });
    } finally {
      setBusy(null);
    }
  }

  async function resend(i: InvitationView) {
    if (busy) return;
    setBusy(i.id);
    try {
      const r = await resendInvitation({ tenantId, invitationId: i.id });
      if (!r.ok) return failed(r.code);
      show(sendStateText(r.sendState, r.sendError), { failure: r.sendState !== "sent" });
    } catch {
      show(teamMessage("failed"), { failure: true });
    } finally {
      setBusy(null);
    }
  }

  async function cancel(i: InvitationView) {
    if (busy) return;
    setBusy(i.id);
    try {
      const r = await cancelInvitation({ tenantId, invitationId: i.id });
      if (!r.ok) return failed(r.code);
      show("Invitation cancelled.");
    } catch {
      show(teamMessage("failed"), { failure: true });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="team-heading" className="flex max-w-3xl flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 id="team-heading" className="text-2xl font-semibold">Team</h1>
          <p className="text-sm text-muted-foreground">
            {canEdit ? "The people who can use oiee for this business." : "Only an owner can invite people, change roles or remove anyone. Ask an owner if something needs to change."}
          </p>
          {canEdit && invitesHeld && (
            <p id="team-invites-held" className="text-sm text-muted-foreground" data-testid="invites-held">
              {INVITES_UNPAID_TEXT}
            </p>
          )}
        </div>
        {canEdit && (
          <Button ref={inviteButton} type="button" className="min-h-11" aria-describedby={invitesHeld ? "team-invites-held" : undefined} onClick={() => setInviteOpen(true)}>
            Invite someone
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">People</h2>
        <ul className="flex flex-col divide-y rounded-lg border bg-card" data-testid="team-members">
          {active.map((m) => {
            const isSole = sole === m.userId;
            const rowBusy = busy === m.userId;
            return (
              <li key={m.userId} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between" data-testid={`member-${m.email}`}>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-sm font-medium break-words">
                    {m.name}
                    {m.isMe && <span className="ml-2 text-xs font-normal text-muted-foreground">You</span>}
                  </p>
                  <p className="text-sm text-muted-foreground break-all">{m.email}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canEdit ? (
                    <>
                      <select
                        aria-label={`Role for ${m.name}`}
                        className={`${selectClass} sm:w-36`}
                        value={shownRole[m.userId] ?? m.role}
                        disabled={isSole || rowBusy}
                        aria-describedby={isSole ? "team-sole-owner" : undefined}
                        onChange={(e) => {
                          const role = e.target.value as MemberRole;
                          if (m.isMe && m.role === "owner" && role !== "owner") setStepping({ member: m, role });
                          else void setRole(m, role);
                        }}
                      >
                        {ROLE_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={isSole || rowBusy}
                        aria-describedby={isSole ? "team-sole-owner" : undefined}
                        onClick={() => setRemoving(m)}
                      >
                        Remove<span className="sr-only"> {m.name}</span>
                      </Button>
                    </>
                  ) : (
                    <span className="text-sm font-medium">{roleLabel(m.role)}</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {canEdit && sole && (
          <p id="team-sole-owner" className="text-sm text-muted-foreground">
            Your business needs at least one owner. To change or remove this owner, make someone else an owner first.
          </p>
        )}
        {active.length <= 1 && canEdit && <p className="text-sm text-muted-foreground">It is just you so far. Invite someone to give them access.</p>}
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Open invitations</h2>
        {invitations.length === 0 ? (
          <p className="text-sm text-muted-foreground">No open invitations.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border bg-card" data-testid="team-invitations">
            {invitations.map((i) => (
              <li key={i.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between" data-testid={`invite-${i.email}`}>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-sm font-medium break-all">{i.email}</p>
                  <p className="text-sm text-muted-foreground">
                    {roleLabel(i.role)}.{" "}
                    {i.expired ? "The invitation has run out. Cancel it, then invite again." : `Open until ${i.expiresLabel}.`}
                  </p>
                  <p className="text-sm text-muted-foreground" data-testid="invite-send-state">
                    {sendStateText(i.sendState, i.sendError)}
                    {i.sentLabel && i.sendState !== "sending" ? ` ${i.sentLabel}.` : ""}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    {!i.expired && (
                      <Button type="button" variant="outline" className="min-h-11" disabled={busy === i.id} onClick={() => resend(i)}>
                        Resend<span className="sr-only"> to {i.email}</span>
                      </Button>
                    )}
                    <Button type="button" variant="outline" className="min-h-11" disabled={busy === i.id} onClick={() => cancel(i)}>
                      Cancel<span className="sr-only"> invitation for {i.email}</span>
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {canEdit && (
        <InviteDialog
          open={inviteOpen}
          onOpenChange={setInviteOpen}
          returnFocus={() => inviteButton.current?.focus()}
          held={invitesHeld}
          onDone={(text, ok) => show(text, { failure: !ok })}
        />
      )}

      <Dialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent aria-describedby="team-remove-desc">
          <DialogHeader>
            <DialogTitle>{removing?.isMe ? "Remove yourself?" : `Remove ${removing?.name}?`}</DialogTitle>
            <DialogDescription id="team-remove-desc">
              {removing
                ? removing.isMe
                  ? "You lose access to this business right away, and you cannot undo this yourself. Another owner would have to invite you again."
                  : `${first(removing.name)} loses access to this business right away. Their past work stays. You can invite them again, or press Undo straight after.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setRemoving(null)}>
              {removing?.isMe ? "Stay" : `Keep ${removing ? first(removing.name) : ""}`}
            </Button>
            <Button type="button" className="min-h-11" disabled={busy !== null} onClick={() => removing && confirmRemove(removing)}>
              {busy ? "Removing" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={stepping !== null} onOpenChange={(o) => !o && setStepping(null)}>
        <DialogContent aria-describedby="team-step-desc">
          <DialogHeader>
            <DialogTitle>Step down as owner?</DialogTitle>
            <DialogDescription id="team-step-desc">
              {stepping ? `You will be ${roleWithArticle(stepping.role)} from now on, and you cannot undo this yourself. Another owner would have to make you an owner again.` : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setStepping(null)}>
              Stay an owner
            </Button>
            <Button type="button" className="min-h-11" disabled={busy !== null} onClick={() => stepping && setRole(stepping.member, stepping.role)}>
              Step down
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6">
        {toast && (
          <QueueToast
            key={toast.key}
            toast={{ key: toast.key, message: toast.text, undo: toast.undo, kind: toast.kind }}
            onUndo={async () => {
              const undo = undoRef.current;
              setToast(null);
              if (undo) await undo();
            }}
            onDismiss={() => setToast(null)}
          />
        )}
      </div>
    </section>
  );
}

function InviteDialog({
  open,
  onOpenChange,
  returnFocus,
  held,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
  /** Invitations wait for the first payment: say so before the form, not only after it. */
  held: boolean;
  onDone: (text: string, ok: boolean) => void;
}) {
  const ids = useId();
  const tenantId = useTenantStamp();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("staff");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useUnsavedGuard(open && email.trim() !== "");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (sending) return;
    if (!email.trim()) {
      setError(teamMessage("invalid"));
      return;
    }
    setSending(true);
    setError(null);
    try {
      const r = await inviteMember({ tenantId, email, role });
      if (!r.ok) {
        setError(teamMessage(r.code));
        return;
      }
      setEmail("");
      onOpenChange(false);
      const ok = r.sendState === "sent";
      onDone(`${INVITE_SAVED} ${sendStateText(r.sendState, r.sendError)}`, ok);
    } catch {
      setError(teamMessage("failed"));
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setError(null); }}>
      <DialogContent
        aria-describedby={`${ids}-desc`}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Invite someone</DialogTitle>
          <DialogDescription id={`${ids}-desc`}>
            {held ? "Save the invite now. After you pay at Go live, press Resend to email it. They open the link and press Join." : "They get an email with a link. Nothing happens until they press Join."}
          </DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-email`}>Email address</Label>
            <Input
              id={`${ids}-email`}
              name="email"
              type="email"
              inputMode="email"
              autoComplete="off"
              className="h-11"
              value={email}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${ids}-err` : undefined}
              onChange={(e) => {
                setEmail(e.target.value);
                // A stale "enter a valid email" must not outlive a valid one.
                if (/^\S+@\S+\.\S+$/.test(e.target.value.trim())) setError(null);
              }}
            />
            {error && (
              <p id={`${ids}-err`} role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-role`}>Role</Label>
            {/* A select ignores Enter, so the next Tab stop was Cancel and Enter there dropped the typed address: Enter here sends, like the email field. */}
            <select
              id={`${ids}-role`}
              name="role"
              className={selectClass}
              value={role}
              onChange={(e) => setRole(e.target.value as MemberRole)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }}
            >
              {ROLE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground" data-testid="role-lines">
              {ROLE_OPTIONS.map((o) => (
                <li key={o.value} className={o.value === role ? "font-medium text-foreground" : undefined}>
                  {o.line}
                </li>
              ))}
            </ul>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-11" disabled={sending}>
              {sending ? (held ? "Saving" : "Sending") : held ? "Save invite" : "Send invite"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
