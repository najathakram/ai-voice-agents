"use client";

import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * "Are you sure" for a change that matters. It says in plain words what will happen, keeps itself open when the
 * answer is a refusal (the reason shows inside it), and puts focus back on the control that opened it (L-018).
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  busy,
  error,
  onConfirm,
  onClose,
  returnFocus,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const ids = useId();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        aria-describedby={`${ids}-desc`}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription id={`${ids}-desc`}>{description}</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="rounded-md border border-destructive/40 bg-danger-soft p-3 text-sm text-foreground" data-testid="confirm-error">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button type="button" className="min-h-11" disabled={busy} onClick={onConfirm}>
            {busy ? "Working" : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
