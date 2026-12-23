"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { QueueToast, type ToastState } from "@/components/today/queue-toast";
import { settingsMessage } from "./model";

export interface ShowOptions {
  /** Present when the change can be taken back: the toast then offers Undo. */
  undo?: () => Promise<void>;
  /** A change that did not happen: the toast stays until it is dismissed. */
  failure?: boolean;
}

export interface ToastHost {
  show: (text: string, options?: ShowOptions) => void;
  /** Render once per screen. The `role="status"` wrapper is always mounted (L-015); only its text comes and goes. */
  node: ReactNode;
}

/**
 * The one status region and toast of the Scheduling screen. `returnFocus` is called after Undo or Dismiss, because the
 * button that was pressed disappears with the toast and focus must not fall to the page body.
 */
export function useToastHost(returnFocus: () => void): ToastHost {
  const [toast, setToast] = useState<(ToastState & { text: string }) | null>(null);
  const key = useRef(0);
  const undoRef = useRef<(() => Promise<void>) | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // Only when focus is on the toast itself (or lost): the timer running out must never pull focus from where the person is.
  const restoreFocus = useCallback(() => {
    const a = document.activeElement;
    if (!a || a === document.body || box.current?.contains(a)) returnFocus();
  }, [returnFocus]);

  const show = useCallback((text: string, options: ShowOptions = {}) => {
    key.current += 1;
    undoRef.current = options.undo ?? null;
    setToast({ key: key.current, text, message: text, undo: Boolean(options.undo), kind: options.failure ? "failure" : "success" });
  }, []);

  const node = (
    <div ref={box} role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6">
      {toast && (
        <QueueToast
          key={toast.key}
          toast={{ key: toast.key, message: toast.text, undo: toast.undo, kind: toast.kind }}
          onUndo={async () => {
            const undo = undoRef.current;
            undoRef.current = null;
            restoreFocus();
            setToast(null);
            if (undo) await undo().catch(() => show(settingsMessage("failed"), { failure: true }));
          }}
          onDismiss={() => {
            restoreFocus();
            setToast(null);
          }}
        />
      )}
    </div>
  );

  return { show, node };
}
