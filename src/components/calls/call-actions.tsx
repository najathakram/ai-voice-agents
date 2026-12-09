"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useTodayActions } from "@/components/today/today-queue";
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
}: {
  callId: string;
  followUpStatus: FollowUpStatus;
  needsYou: boolean;
  callerE164: string | null;
  withheld: boolean;
  label: string;
}) {
  const today = useTodayActions();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [called, setCalled] = useState(false);

  const next: FollowUpStatus = followUpStatus === "done" || !needsYou ? "needs_action" : "done";
  const statusLabel = needsYou ? "Mark done" : followUpStatus === "done" ? "Reopen" : "Flag for follow-up";
  const busy = pending || today?.changingIds.includes(callId);

  function apply(to: FollowUpStatus) {
    if (today) {
      today.change(callId, to, followUpStatus, label);
      return;
    }
    startTransition(async () => {
      let r: { ok: boolean; message: string };
      try {
        r = await setFollowUp(callId, to);
      } catch {
        r = { ok: false, message: "That change could not be saved. Try again." };
      }
      setMessage({ ok: r.ok, text: r.message });
    });
  }

  const canCall = !withheld && Boolean(callerE164);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {canCall ? (
          <Button asChild className="min-h-11">
            <a href={`tel:${callerE164}`} onClick={() => setCalled(true)}>Call back</a>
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
              Not yet
            </Button>
          </div>
        </div>
      )}
      {!today && (
        <p role="status" aria-live="polite" className={message?.ok === false ? "text-sm text-danger" : "text-sm text-muted-foreground"}>
          {message?.text}
        </p>
      )}
    </div>
  );
}
