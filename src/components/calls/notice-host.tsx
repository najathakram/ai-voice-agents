"use client";

import { createContext, useContext, useRef, useState, useTransition } from "react";
import { recordSignal } from "@/lib/signals";
import { useTodayActions } from "@/components/today/today-queue";
import { QueueToast, type ToastState } from "@/components/today/queue-toast";

export type Notify = (message: string, opts?: { undo?: () => Promise<boolean>; focusAfter?: () => void; failure?: boolean }) => void;

const HostContext = createContext<Notify | null>(null);

const FAILED = "That change could not be saved. Try again.";

/**
 * The call page's one status region (L-015): always mounted, messages are rendered into it. Inside Today the
 * queue owns the region instead, so this is used on the standalone call page only.
 */
export function CallNoticeHost({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [, startTransition] = useTransition();
  const key = useRef(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<(() => void) | undefined>(undefined);
  const undoRef = useRef<{ run: () => Promise<boolean>; focusAfter?: () => void } | null>(null);

  const show = (message: string, undo: boolean, failure?: boolean) => {
    key.current += 1;
    setToast({ key: key.current, message, undo, kind: failure ? "failure" : "success" });
  };

  const notify: Notify = (message, opts) => {
    undoRef.current = opts?.undo ? { run: opts.undo, focusAfter: opts.focusAfter } : null;
    focusRef.current = opts?.focusAfter;
    show(message, Boolean(opts?.undo), opts?.failure);
  };

  function onUndo() {
    const u = undoRef.current;
    if (!u) return;
    undoRef.current = null;
    u.focusAfter?.();
    setToast(null);
    startTransition(async () => {
      let ok = false;
      try {
        ok = await u.run();
      } catch {
        ok = false;
      }
      if (ok) {
        recordSignal("undo_used", "calls", "call.undo");
        show("Put back.", false);
      } else {
        recordSignal("undo_refused", "calls", "call.undo");
        undoRef.current = u;
        show(FAILED, true, true);
      }
    });
  }

  function dismiss() {
    // Never leave focus on <body> when the control that held it disappears (L-018).
    if (wrapRef.current?.contains(document.activeElement)) {
      (focusRef.current ?? (() => document.querySelector<HTMLElement>("[data-call-heading]")?.focus()))();
    }
    setToast(null);
  }

  return (
    <HostContext.Provider value={notify}>
      {children}
      <div ref={wrapRef} role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6">
        {toast && <QueueToast key={toast.key} toast={toast} onUndo={onUndo} onDismiss={dismiss} />}
      </div>
    </HostContext.Provider>
  );
}

/** Where a call control says what happened: the Today queue's region inside Today, the page's own region elsewhere. */
export function useNotify(): Notify | null {
  const today = useTodayActions();
  const host = useContext(HostContext);
  return today?.notify ?? host;
}
