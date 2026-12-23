"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/calls/notice-host";
import { useTodayActions } from "@/components/today/today-queue";
import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { failureMessage } from "@/components/customers/messages";
import { recordSignal } from "@/lib/signals";
import { FEEDBACK_LABEL, FEEDBACK_REASONS, type FeedbackReason } from "@/modules/calls/feedback";
import { setCallFeedback, withdrawCallFeedback } from "@/modules/calls/feedback-actions";
import type { ActionResult } from "@/modules/customers/result";

/**
 * "Report a problem with this call" (docs/26, M1): the product's own counter-metric. A plain outline button (like Mark done) opens a short list of
 * reasons, one tap saves. Afterwards the call says what you said, with Change and Remove (Remove has an Undo).
 * No free text: the transcript holds the details and a note belongs on the customer.
 */
export function CallFeedback({ callId, mine }: { callId: string; mine: FeedbackReason | null }) {
  const notify = useNotify();
  const tenantId = useTenantStamp();
  const area = useTodayActions() ? "today" : "calls";
  const [current, setCurrent] = useState<FeedbackReason | null>(mine);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const pendingFocus = useRef(false);
  const mainRef = useRef<HTMLButtonElement>(null);
  const firstChoiceRef = useRef<HTMLButtonElement>(null);

  // Whatever held focus is replaced by the new state, so focus goes to its successor (L-018).
  useEffect(() => {
    if (pendingFocus.current && !open && mainRef.current) {
      pendingFocus.current = false;
      mainRef.current.focus();
    }
  }, [current, open]);
  useEffect(() => {
    if (open) firstChoiceRef.current?.focus();
  }, [open]);

  const focusAfter = () => {
    pendingFocus.current = true;
  };

  async function save(reason: FeedbackReason | null): Promise<ActionResult> {
    try {
      return reason ? await setCallFeedback({ tenantId, callId, reason }) : await withdrawCallFeedback({ tenantId, callId });
    } catch {
      return { ok: false, code: "failed" };
    }
  }

  async function apply(next: FeedbackReason | null, message: string) {
    const previous = current;
    setBusy(true);
    const r = await save(next);
    setBusy(false);
    if (!r.ok) {
      recordSignal("save_failed", area, "call.feedback");
      notify?.(failureMessage(r.code), { failure: true });
      return;
    }
    setCurrent(next);
    setOpen(false);
    focusAfter();
    notify?.(message, {
      undo: async () => {
        const back = await save(previous);
        if (back.ok) setCurrent(previous);
        return back.ok;
      },
      focusAfter,
    });
  }

  function close() {
    // The opener unmounted while the list was open, so focus goes to its successor once it is back (L-018).
    focusAfter();
    setOpen(false);
  }

  if (open) {
    return (
      <div
        role="group"
        aria-label="What went wrong with this call"
        className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3"
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
        }}
      >
        <p className="text-sm font-medium">What went wrong?</p>
        <ul className="flex flex-col gap-1.5">
          {FEEDBACK_REASONS.map((reason, i) => (
            <li key={reason}>
              <Button
                ref={i === 0 ? firstChoiceRef : undefined}
                type="button"
                variant="outline"
                className="min-h-11 w-full justify-start whitespace-normal text-left"
                disabled={busy}
                aria-current={reason === current ? "true" : undefined}
                onClick={() => void apply(reason, current ? "Changed what you said." : "Saved. This call is marked for follow-up.")}
              >
                {FEEDBACK_LABEL[reason]}
              </Button>
            </li>
          ))}
        </ul>
        <div>
          <Button type="button" variant="ghost" className="min-h-11" onClick={close}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  if (current) {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" aria-label="Your feedback on this call" role="group">
        <p className="min-w-0 text-sm">
          <span className="text-muted-foreground">You said: </span>
          <span className="font-medium">{FEEDBACK_LABEL[current]}</span>
        </p>
        <div className="flex gap-1">
          <Button
            ref={mainRef}
            type="button"
            variant="ghost"
            className="min-h-11"
            disabled={busy}
            onClick={() => setOpen(true)}
          >
            Change
          </Button>
          <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void apply(null, "Feedback removed.")}>
            Remove
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <Button
        ref={mainRef}
        type="button"
        variant="outline"
        className="min-h-11"
        aria-haspopup="true"
        aria-expanded={false}
        onClick={() => setOpen(true)}
      >
        Report a problem with this call
      </Button>
    </div>
  );
}
