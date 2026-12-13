"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

const inSettings = (p: string) => p.startsWith("/settings/");

/**
 * After a client-side page change, move focus into the page so the next Tab starts there and not back in the sidebar.
 * Inside Settings the target is the section content (after the section list), so Tab reaches the page's own controls.
 * It does nothing on the first load, on search-param-only changes (the path is unchanged), or while someone is typing.
 */
export function FocusOnNavigate() {
  const pathname = usePathname();
  const previous = useRef(pathname);
  useEffect(() => {
    const from = previous.current;
    previous.current = pathname;
    if (from === pathname) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
    const within = inSettings(from) && inSettings(pathname);
    const target = (within && document.getElementById("settings-content")) || document.getElementById("main-content");
    target?.focus({ preventScroll: true });
  }, [pathname]);
  return null;
}
