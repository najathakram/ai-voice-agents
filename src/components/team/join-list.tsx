"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { acceptInvitation } from "@/modules/team/actions";
import { roleLabel } from "@/modules/team/model";
import type { MyInvitationView } from "@/modules/team/queries";

const FAILED: Record<string, string> = {
  expired: "This invitation has run out. Ask the owner to invite you again.",
  not_found: "That invitation is no longer open. Ask the owner to invite you again.",
  unauthenticated: "Sign in again to join.",
  failed: "That did not work. Try again.",
};

/** The open invitations for the signed-in address, each with its own Join button. Nobody is added until Join is pressed. */
export function JoinList({ invitations }: { invitations: MyInvitationView[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  async function join(id: string) {
    if (busy) return;
    setBusy(id);
    setMessage("");
    try {
      const r = await acceptInvitation({ invitationId: id });
      if (r.ok) {
        // A full load, not router.replace: the action revalidates the layout, and that fresh /join ("no open invitations") could
        // arrive after the client navigation and leave a person who had just joined on it.
        window.location.replace("/");
        return;
      }
      setMessage(FAILED[r.code] ?? FAILED.failed!);
      router.refresh();
    } catch {
      setMessage(FAILED.failed!);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col divide-y rounded-lg border" data-testid="join-invitations">
        {invitations.map((i) => (
          <li key={i.id} className="flex flex-col gap-3 p-4" data-testid={`join-${i.tenantName}`}>
            <div className="flex flex-col gap-0.5">
              <p className="text-base font-semibold break-words">{i.tenantName}</p>
              {i.expired ? (
                <p className="text-sm text-muted-foreground">This invitation has run out. Ask the owner to invite you again.</p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  You will join as {roleLabel(i.role).toLowerCase() === "owner" ? "an owner" : `a ${roleLabel(i.role).toLowerCase()}`}. Open until {i.expiresLabel}.
                </p>
              )}
            </div>
            {!i.expired && (
              <div>
                <Button type="button" className="min-h-11 w-full sm:w-auto" disabled={busy !== null} onClick={() => join(i.id)}>
                  {busy === i.id ? "Joining" : "Join"}
                  <span className="sr-only"> {i.tenantName}</span>
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <p role="status" className="min-h-5 text-sm text-destructive">
        {message}
      </p>
    </div>
  );
}
