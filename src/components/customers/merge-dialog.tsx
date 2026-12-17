"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { findCustomers, mergeContacts, unmergeContact, type PickerItem } from "@/modules/customers/actions";
import { useCustomerActions } from "./context";
import { MERGE_BUTTON_ID, restoreFocusTo } from "./focus";
import { failureMessage } from "./messages";

export function MergeDialog({
  open,
  onOpenChange,
  intoId,
  intoTitle,
  initialQuery,
  onMerged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once when the merge has gone through (before the dialog closes). */
  onMerged?: () => void;
  intoId: string;
  intoTitle: string;
  initialQuery: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby="merge-desc" onCloseAutoFocus={restoreFocusTo(MERGE_BUTTON_ID)}>
        <DialogHeader>
          <DialogTitle>Merge with another customer</DialogTitle>
          <DialogDescription id="merge-desc">Search for the duplicate and pick it.</DialogDescription>
        </DialogHeader>
        <MergeBody intoId={intoId} intoTitle={intoTitle} initialQuery={initialQuery} onMerged={onMerged} close={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

type Found = { q: string; items: PickerItem[] | null };

function MergeBody({ intoId, intoTitle, initialQuery, onMerged, close }: { intoId: string; intoTitle: string; initialQuery: string; onMerged?: () => void; close: () => void }) {
  const { perform } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [q, setQ] = useState(initialQuery);
  const [found, setFound] = useState<Found | null>(null);
  const [picked, setPicked] = useState<PickerItem | null>(null);
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState<string | null>(null);
  const seq = useRef(0);

  // Debounced search. Loading is "the answer on screen is for an older query", so no state is set in the effect itself.
  useEffect(() => {
    if (picked) return;
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      let items: PickerItem[] | null = null;
      try {
        const r = await findCustomers({ q, excludeId: intoId });
        items = r.ok ? r.items : null;
      } catch {
        items = null;
      }
      if (mine === seq.current) setFound({ q, items });
    }, 250);
    return () => clearTimeout(timer);
  }, [q, intoId, picked]);

  function confirm() {
    if (!picked || pending) return;
    const from = picked;
    setFailed(null);
    startTransition(async () => {
      const r = await perform(() => mergeContacts({ tenantId, fromId: from.id, intoId }), {
        success: "Merged. You can undo this.",
        undo: () => () => unmergeContact({ tenantId, contactId: from.id }),
        // The dialog is modal, so a toast behind it would not be announced: the failure is said here, beside the button.
        quietFail: true,
      });
      if (r.ok) {
        onMerged?.();
        close();
      } else {
        setFailed(failureMessage(r.code));
      }
    });
  }

  if (picked) {
    return (
      <div className="flex flex-col gap-4">
        <p className="rounded-lg bg-muted px-3 py-3 text-sm">
          Their calls, jobs and notes move to <strong className="font-semibold">{intoTitle}</strong>.
        </p>
        <p className="text-sm">
          <span className="text-muted-foreground">Merging in: </span>
          <strong className="font-semibold">{picked.title}</strong>
          {picked.phone ? <span className="tabular text-muted-foreground">, {picked.phone}</span> : null}
        </p>
        {failed && <p role="alert" className="text-sm text-danger">{failed}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => { setFailed(null); setPicked(null); }}>Back</Button>
          <Button type="button" className="min-h-11" aria-disabled={pending} onClick={confirm}>{pending ? "Merging" : "Merge customers"}</Button>
        </DialogFooter>
      </div>
    );
  }

  const loading = !found || found.q !== q;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="merge-q" className="text-sm font-medium">Name or number</label>
        <Input id="merge-q" value={q} onChange={(e) => setQ(e.target.value)} maxLength={60} autoComplete="off" className="h-11" />
      </div>
      <div aria-live="polite" className="min-h-24">
        {loading ? (
          <p className="text-sm text-muted-foreground">Searching</p>
        ) : found.items === null ? (
          <p className="text-sm text-danger">The search did not work. Try again.</p>
        ) : found.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No customers match.</p>
        ) : (
          <ul className="flex flex-col gap-1.5" aria-label="Customers you can merge in">
            {found.items.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setPicked(c)}
                  className="flex min-h-11 w-full min-w-0 flex-col items-start justify-center rounded-lg border bg-card px-3 py-1.5 text-left text-sm hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span className="max-w-full truncate font-medium">{c.title}</span>
                  {c.phone && <span className="tabular text-xs text-muted-foreground">{c.phone}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" className="min-h-11" onClick={close}>Cancel</Button>
      </DialogFooter>
    </div>
  );
}
