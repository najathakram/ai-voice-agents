"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useNotify } from "@/components/calls/notice-host";
import { useTodayActions } from "@/components/today/today-queue";
import { SignedOutNotice } from "@/components/session/signed-out-notice";
import { recordSignal } from "@/lib/signals";
import { sessionEnded } from "@/lib/session";
import { setFollowUp } from "@/modules/calls/actions";
import type { FollowUpStatus } from "@/modules/calls/types";

/**
 * Call back and follow-up controls for one call. Inside Today the status change goes through the
 * queue (optimistic removal, toast, undo); on the standalone page it saves here and says so.
 */
export function CallActions({
  callId,
  followUpStatus,
  needsYou,
  callerE164,
  withheld,
  label,
  callBack,
}: {
  callId: string;
  followUpStatus: FollowUpStatus;
  needsYou: boolean;
  callerE164: string | null;
  withheld: boolean;
  label: string;
  /** The caller's call-back request: another number to ring (null when it is their own) and the best time they gave. */
  callBack?: { other: { e164: string; display: string } | null; bestTime: string | null } | null;
}) {
  const tenantId = useTenantStamp();
  const today = useTodayActions();
  const [pending, startTransition] = useTransition();
  const notify = useNotify();
  const [called, setCalled] = useState(false);
  const [signedOut, setSignedOut] = useState(false);

  const next: FollowUpStatus = followUpStatus === "done" || !needsYou ? "needs_action" : "done";
  const statusLabel = needsYou ? "Mark done" : followUpStatus === "done" ? "Reopen" : "Flag for follow-up";
  const busy = pending || today?.changingIds.includes(callId);

  function apply(to: FollowUpStatus) {
    if (today) {
      today.change([{ id: callId, previous: followUpStatus }], to, label);
      return;
    }
    startTransition(async () => {
      let r: { ok: boolean; message: string; signedOut?: true };
      try {
        r = await setFollowUp(tenantId, callId, to);
      } catch {
        // A redirect to sign-in comes back as a thrown error: ask the browser whether the session is gone.
        r = (await sessionEnded())
          ? { ok: false, message: "", signedOut: true }
          : { ok: false, message: "That change could not be saved. Try again." };
      }
      if (!r.ok) recordSignal("save_failed", "calls", "call.follow_up");
      if (r.signedOut) {
        setSignedOut(true);
        return;
      }
      setSignedOut(false);
      notify?.(r.message, { failure: !r.ok });
    });
  }

  const callerNumber = withheld ? null : callerE164;
  const dial = callBack?.other?.e164 ?? callerNumber;

  return (
    <div className="flex flex-col gap-3">
      {signedOut && <SignedOutNotice />}
      {callBack && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 text-sm">
          {callBack.other && (
            <>
              <dt className="text-muted-foreground">Call back on</dt>
              <dd className="tabular text-base font-semibold">{callBack.other.display}</dd>
              {callerNumber && (
                <>
                  <dt className="text-muted-foreground">Called from</dt>
                  <dd>
                    <a
                      href={`tel:${callerNumber}`}
                      onClick={() => setCalled(true)}
                      className="tabular inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {label}
                    </a>
                  </dd>
                </>
              )}
            </>
          )}
          {callBack.bestTime && (
            <>
              <dt className="text-muted-foreground">Best time</dt>
              <dd className="break-words">{callBack.bestTime}</dd>
            </>
          )}
        </dl>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {dial ? (
          <Button asChild className="min-h-11">
            <a href={`tel:${dial}`} onClick={() => setCalled(true)}>Call back</a>
          </Button>
        ) : (
          <p className="min-w-0 text-sm text-muted-foreground">
            {withheld
              ? "Caller ID was withheld, so there is no number to call back."
              : "No caller number was captured for this call."}
          </p>
        )}
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => apply(next)}>
          {busy ? "Saving…" : statusLabel}
        </Button>
      </div>
      {called && needsYou && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-3" role="group" aria-label="After calling back">
          <p className="min-w-0 text-sm font-medium">Did you reach them?</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className="min-h-11"
              disabled={busy}
              onClick={() => {
                setCalled(false);
                apply("done");
              }}
            >
              Yes, mark done
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setCalled(false)}>
              Keep on Today
            </Button>
          </div>
          <p className="w-full text-sm text-muted-foreground">Keep on Today closes this question. Nothing is recorded.</p>
        </div>
      )}
    </div>
  );
}
