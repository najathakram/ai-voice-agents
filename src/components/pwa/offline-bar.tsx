"use client";

import { useSyncExternalStore } from "react";

function subscribe(notify: () => void) {
  window.addEventListener("offline", notify);
  window.addEventListener("online", notify);
  return () => {
    window.removeEventListener("offline", notify);
    window.removeEventListener("online", notify);
  };
}

/**
 * In-flow bar for the content column (rendered above the app header), so the fixed sidebar never covers it.
 * A polite live region without role=status: the region is always mounted (so the message is announced), and the
 * page's own status toasts stay the only role=status element.
 */
export function OfflineBar() {
  const offline = useSyncExternalStore(subscribe, () => !navigator.onLine, () => false);
  return (
    <div
      aria-live="polite"
      aria-atomic="true"
      data-testid="offline-bar"
      className={offline ? "bg-foreground px-4 py-2 text-center text-sm text-background" : "sr-only"}
    >
      {offline ? "You are offline. Changes will not save until you reconnect." : ""}
    </div>
  );
}
