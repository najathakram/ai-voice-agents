"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { restoreFocusTo } from "@/components/customers/focus";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const EXPORT_BUTTON_ID = "calls-export-button";

/** Plain words for each way the route can refuse. Nothing here comes from the response body. */
function failureWords(status: number): string {
  if (status === 401) return "You have been signed out. Sign in again to export.";
  if (status === 403) return "You no longer have access to exports for this business.";
  if (status === 400) return "This search is too short to export. Change it and try again.";
  return "The file could not be made. Nothing was exported. Try again.";
}

/**
 * Export button and dialog on Calls, for owners and managers. The dialog says what the file holds before anything is
 * downloaded. The file is fetched from the route (which checks the role again and records the export before it sends
 * anything), so a refusal or a failure shows here in words instead of as a broken download. The file lives in memory
 * only until it is saved.
 */
export function ExportDialog({ href, viewLabel, zoneLabel }: { href: string; viewLabel: string; zoneLabel: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cut, setCut] = useState(false);

  function change(next: boolean) {
    setOpen(next);
    if (!next) {
      setError(null);
      setCut(false);
    }
  }

  async function download() {
    setBusy(true);
    setError(null);
    setCut(false);
    try {
      const res = await fetch(href, { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) {
        setError(failureWords(res.status));
        return;
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "calls.csv";
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      // Cut at the cap: stay open and say so. Otherwise the file is saved and the dialog is done.
      if (res.headers.get("x-export-truncated") === "true") setCut(true);
      else change(false);
    } catch {
      setError(failureWords(500));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <Button id={EXPORT_BUTTON_ID} type="button" variant="outline" className="min-h-11 shrink-0 px-3" onClick={() => setOpen(true)}>
        <Download className="size-4" aria-hidden="true" />
        Export
      </Button>
      <DialogContent data-testid="calls-export-dialog" onCloseAutoFocus={restoreFocusTo(EXPORT_BUTTON_ID)}>
        <DialogHeader>
          <DialogTitle>Export calls</DialogTitle>
          <DialogDescription>The calls in this view: {viewLabel}.</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>A CSV file you can open in a spreadsheet.</li>
          <li>One row per call: time, caller, outcome, status, follow-up and length. Newest first, up to 5,000 calls.</li>
          <li>Times are in {zoneLabel}.</li>
          <li>Transcripts, recordings and summaries are not included.</li>
          <li>Each export is recorded in the activity log.</li>
        </ul>
        {error && (
          <p role="alert" data-testid="calls-export-error" className="text-sm text-danger">
            {error}
          </p>
        )}
        {cut && (
          <p role="alert" data-testid="calls-export-cut" className="text-sm text-muted-foreground">
            The file was saved. This view has more than 5,000 calls, so it holds the newest 5,000. Narrow the view to export the rest.
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" className="min-h-11">{cut ? "Close" : "Cancel"}</Button>
          </DialogClose>
          <Button type="button" className="min-h-11" disabled={busy} onClick={() => void download()}>
            {busy ? "Preparing the file" : "Download CSV"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
