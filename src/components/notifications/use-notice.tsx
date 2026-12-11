"use client";

import { useRef, useState, useTransition } from "react";
import { QueueToast, type ToastState } from "@/components/today/queue-toast";

export type Notice = (message: string, opts?: { undo?: () => Promise<boolean>; failure?: boolean }) => void;

const UNDO_FAILED = "That change could not be put back. Try again.";

/**
 * One status region per screen (L-015): the wrapper is always mounted and the toast is rendered into it, never the
 * other way round. The undo toast is the same QueueToast the Today queue and Customers use (ADR-003).
 * Render `region` once, at the end of the screen.
 */
export function useNotice(): { notify: Notice; region: React.ReactNode } {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [, startTransition] = useTransition();
  const key = useRef(0);
  const undoRef = useRef<(() => Promise<boolean>) | null>(null);

  const show = (message: string, undo: boolean, kind?: "failure") => {
    key.current += 1;
    setToast({ key: key.current, message, undo, kind });
  };

  const notify: Notice = (message, opts) => {
    undoRef.current = opts?.undo ?? null;
    show(message, Boolean(opts?.undo), opts?.failure ? "failure" : undefined);
  };

  function onUndo() {
    const run = undoRef.current;
    if (!run) return;
    undoRef.current = null;
    setToast(null);
    startTransition(async () => {
      let ok = false;
      try {
        ok = await run();
      } catch {
        ok = false;
      }
      if (ok) show("Put back.", false);
      else {
        undoRef.current = run;
        show(UNDO_FAILED, true, "failure");
      }
    });
  }

  const region = (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6">
      {toast && <QueueToast key={toast.key} toast={toast} onUndo={onUndo} onDismiss={() => setToast(null)} />}
    </div>
  );

  return { notify, region };
}
