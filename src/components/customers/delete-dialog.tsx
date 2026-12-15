"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { deleteCustomerRecords } from "@/modules/customers/actions";
import { useCustomerActions } from "./context";
import { DELETE_BUTTON_ID, restoreFocusTo } from "./focus";
import { failureMessage } from "./messages";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One toast after a deletion: what happened, and what the owner still has to do themselves. */
function doneMessage(title: string, calendarEventsLeft: number, recordingsNotRemoved: number): string {
  let m = `Deleted the records of ${title}.`;
  if (calendarEventsLeft > 0) m += ` ${plural(calendarEventsLeft, "visit is", "visits are")} still on your Google Calendar. Remove ${calendarEventsLeft === 1 ? "it" : "them"} there.`;
  if (recordingsNotRemoved > 0) m += ` ${plural(recordingsNotRemoved, "recording was", "recordings were")} not removed. Ask support to remove ${recordingsNotRemoved === 1 ? "it" : "them"}.`;
  return m;
}

export function DeleteDialog({ open, onOpenChange, contactId, title }: { open: boolean; onOpenChange: (open: boolean) => void; contactId: string; title: string }) {
  const { perform } = useCustomerActions();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState<string | null>(null);

  function confirm() {
    if (pending) return;
    setFailed(null);
    startTransition(async () => {
      const r = await perform(() => deleteCustomerRecords({ contactId }), {
        success: (x) => doneMessage(title, x.calendarEventsLeft, x.recordingsNotRemoved),
        // The customer is gone, so the toast must not name them as "another customer" (and there is no way back).
        customer: undefined,
        // The dialog is modal, so a toast behind it would not be announced: the failure is said here, beside the button.
        quietFail: true,
      });
      if (r.ok) {
        onOpenChange(false);
        router.replace("/customers", { scroll: false });
      } else {
        setFailed(failureMessage(r.code));
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!pending) onOpenChange(o); }}>
      <DialogContent aria-describedby="delete-desc" onCloseAutoFocus={restoreFocusTo(DELETE_BUTTON_ID)}>
        <DialogHeader>
          <DialogTitle>Delete this customer&apos;s records?</DialogTitle>
          <DialogDescription id="delete-desc">
            This permanently deletes <strong className="font-semibold">{title}</strong>: the customer, their calls, transcripts and recordings, text
            messages, jobs, visits and notes. It cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Billing usage entries and text opt-in and opt-out records stay (the opt-out record keeps the phone number, so an opt-out is still honoured).</li>
          <li>Visits already on your Google Calendar stay there. You remove those in Google Calendar.</li>
        </ul>
        {failed && <p role="alert" className="text-sm text-danger">{failed}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11" disabled={pending} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" variant="destructive" className="min-h-11" aria-disabled={pending} onClick={confirm}>{pending ? "Deleting" : "Delete records"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
