"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { restoreFocusTo } from "@/components/customers/focus";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** What differs between the two exports. Everything else (refusals, download, focus) is shared. */
const KINDS = {
  calls: {
    title: "Export calls",
    scope: "The calls in this view",
    file: "calls.csv",
    lines: (zone: string) => [
      "One row per call: time, caller, outcome, status, follow-up and length. Newest first, up to 5,000 calls.",
      `Times are in ${zone}.`,
      "Transcripts, recordings and summaries are not included.",
    ],
    cut: "This view has more than 5,000 calls, so it holds the newest 5,000.",
  },
  customers: {
    title: "Export customers",
    scope: "The customers in this view",
    file: "customers.csv",
    lines: (zone: string) => [
      "One row per customer: name, phone, email, address, last activity, and the current job's stage and next step. Newest activity first, up to 5,000 customers.",
      `Times are in ${zone}.`,
      "Call history, job details and notes are not included.",
    ],
    cut: "This view has more than 5,000 customers, so it holds the 5,000 with the newest activity.",
  },
} as const;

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
export function ExportDialog({ href, viewLabel, zoneLabel, kind = "calls" }: { href: string; viewLabel: string; zoneLabel: string; kind?: keyof typeof KINDS }) {
  const k = KINDS[kind];
  const buttonId = `${kind}-export-button`;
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
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? k.file;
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
      <Button id={buttonId} type="button" variant="outline" className="min-h-11 shrink-0 px-3" onClick={() => setOpen(true)}>
        <Download className="size-4" aria-hidden="true" />
        Export
      </Button>
      <DialogContent data-testid={`${kind}-export-dialog`} onCloseAutoFocus={restoreFocusTo(buttonId)}>
        <DialogHeader>
          <DialogTitle>{k.title}</DialogTitle>
          <DialogDescription>{k.scope}: {viewLabel}.</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>A CSV file you can open in a spreadsheet.</li>
          {k.lines(zoneLabel).map((line) => (
            <li key={line}>{line}</li>
          ))}
          <li>Each export is recorded in the activity log.</li>
        </ul>
        {error && (
          <p role="alert" data-testid={`${kind}-export-error`} className="text-sm text-danger">
            {error}
          </p>
        )}
        {cut && (
          <p role="alert" data-testid={`${kind}-export-cut`} className="text-sm text-muted-foreground">
            The file was saved. {k.cut} Narrow the view to export the rest.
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
