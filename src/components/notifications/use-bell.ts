"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BELL_REFRESH_MS } from "@/modules/notifications/present";
import type { BellResult } from "@/modules/notifications/bell";
import type { NotificationItem } from "@/modules/notifications/queries";

export interface BellState {
  loaded: boolean;
  unread: number;
  items: NotificationItem[];
  /** The business time zone, so times here match the Alerts page. */
  timeZone: string;
  /** The business this bell is showing (from its own answer), sent with its saves. */
  tenantId: string;
}

const CHANGED = "oiee:alerts-changed";

/** Screens call this after a write so the bell does not wait up to a minute to catch up. */
export function announceAlertsChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED));
}

/**
 * The bell's data. It asks on mount, whenever the window gets focus or becomes visible, and every 60 seconds.
 * There is no realtime socket. A failed ask keeps what was shown (a stale count is better than a blank one).
 * It reads GET /api/notifications/bell with a plain fetch, never a server action: actions run in the router's queue,
 * and one cut off by a lost connection could make the router replace the screen (and its offline bar) with the
 * offline page. While the browser is offline it does not ask at all, and it asks once when the connection is back.
 */
export function useBell(): BellState & { refresh: () => Promise<void>; patch: (fn: (s: BellState) => BellState) => void } {
  const [state, setState] = useState<BellState>({ loaded: false, unread: 0, items: [], timeZone: "UTC", tenantId: "" });
  const alive = useRef(true);
  // Only the newest ask may set the count: a slow older answer never overwrites a fresher one.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const seq = ++latest.current;
    try {
      // A plain GET, outside the router: a request cut off by a lost connection only rejects here.
      const res = await fetch("/api/notifications/bell", { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) return;
      const r = (await res.json()) as BellResult;
      if (alive.current && seq === latest.current && r.ok) setState({ loaded: true, unread: r.unread, items: r.items, timeZone: r.timeZone, tenantId: r.tenantId });
    } catch {
      // keep the last answer
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    // First answer on the next tick: the effect body itself sets no state.
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), BELL_REFRESH_MS);
    const onFocus = () => void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    window.addEventListener(CHANGED, onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive.current = false;
      window.clearTimeout(first);
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
      window.removeEventListener(CHANGED, onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  return { ...state, refresh, patch: (fn) => setState(fn) };
}
