"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SCREEN } from "./words";

export const TOAST_MS = 8000;

export interface ToastState {
  key: number;
  message: string;
  /** Present when the change can be taken back from the toast. */
  undo: (() => void) | null;
  /** Put focus on Undo once nothing modal is open (a move made from the dialog). */
  focusUndo?: boolean;
}

/** One toast. Mounted per toast (keyed), so its hover and focus state start fresh every time. */
function ToastCard({ toast, onDismiss, focusBlocked }: { toast: ToastState; onDismiss: () => void; focusBlocked: boolean }) {
  const [held, setHeld] = useState({ hover: false, focus: false });
  const paused = held.hover || held.focus;
  const remaining = useRef(TOAST_MS);
  const startedAt = useRef(0);

  const undoRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (toast.focusUndo && !focusBlocked) undoRef.current?.focus();
  }, [toast.focusUndo, focusBlocked]);

  useEffect(() => {
    if (paused) return;
    startedAt.current = Date.now();
    const id = window.setTimeout(onDismiss, remaining.current);
    return () => {
      window.clearTimeout(id);
      remaining.current = Math.max(500, remaining.current - (Date.now() - startedAt.current));
    };
  }, [paused, onDismiss]);

  return (
    <div
      className="pointer-events-auto flex max-w-md flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-lg"
      onMouseEnter={() => setHeld((h) => ({ ...h, hover: true }))}
      onMouseLeave={() => setHeld((h) => ({ ...h, hover: false }))}
      onFocusCapture={() => setHeld((h) => ({ ...h, focus: true }))}
      onBlurCapture={() => setHeld((h) => ({ ...h, focus: false }))}
    >
      <span>{toast.message}</span>
      {toast.undo && (
        <Button
          ref={undoRef}
          variant="link"
          className="min-h-11 px-1"
          onClick={() => {
            const undo = toast.undo;
            onDismiss();
            undo?.();
          }}
        >
          {SCREEN.undo}
        </Button>
      )}
      <Button variant="ghost" className="min-h-11 px-2 text-muted-foreground" onClick={onDismiss}>
        {SCREEN.close}
      </Button>
    </div>
  );
}

/**
 * One always-mounted status region (L-015); the message is rendered into it. The message goes first in the text so a
 * reader meets it before the buttons. It goes away after 8 seconds, and waits while the pointer or the focus is on it.
 */
export function ToastHost({ toast, onDismiss, focusBlocked = false }: { toast: ToastState | null; onDismiss: () => void; focusBlocked?: boolean }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="appointments-toast"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-[60] flex justify-center px-4 lg:bottom-6"
    >
      {toast && <ToastCard key={toast.key} toast={toast} onDismiss={onDismiss} focusBlocked={focusBlocked} />}
    </div>
  );
}
