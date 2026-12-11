"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

/** How often a visible screen asks the server for fresh data. */
export const REFRESH_EVERY_MS = 60_000;
/** A tab that becomes visible twice within this time refreshes once. */
const MIN_GAP_MS = 1_000;

/**
 * Keeps a screen current: refreshes the page data when the tab becomes visible again and every 60 seconds while it
 * is visible (never while hidden), and says when the data on screen was last rendered ("Updated 11:02"). The time
 * comes from the server render (business time zone), so it only changes when a refresh really arrived.
 *
 * router.refresh() re-renders the server parts and keeps client state, so typed text and open forms or dialogs stay
 * as they are. Nothing here animates, so reduced motion needs no special case.
 */
export function ScreenRefresh({
  updatedAt,
  intervalMs = REFRESH_EVERY_MS,
  note,
}: {
  updatedAt: string;
  intervalMs?: number;
  /** Optional line shown under "Updated" (the Delayed note). Rendered by the server page, so it stays server markup. */
  note?: React.ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const pendingRef = useRef(false);
  const lastRef = useRef(0);

  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const refresh = () => {
      if (pendingRef.current) return;
      lastRef.current = Date.now();
      startTransition(() => router.refresh());
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const start = () => {
      stop();
      timer = setInterval(() => {
        if (document.visibilityState === "visible") refresh();
      }, intervalMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        if (Date.now() - lastRef.current >= MIN_GAP_MS) refresh();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, intervalMs]);

  const line = (
    <p data-screen-updated className="tabular text-xs text-muted-foreground">
      Updated {updatedAt}
    </p>
  );
  if (!note) return line;
  return (
    <div className="flex flex-col gap-1">
      {line}
      {note}
    </div>
  );
}
