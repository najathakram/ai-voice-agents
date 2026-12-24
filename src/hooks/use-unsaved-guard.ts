import { useEffect } from "react";

const LEAVE_QUESTION = "Leave this page? What you typed is not saved.";

// One question per click, however many forms on the page hold unsaved text.
const asked = new WeakSet<Event>();

/** A click on a link that opens another page of the app in this tab. Other sites are left to `beforeunload`. */
function askBeforeLeaving(e: MouseEvent) {
  if (asked.has(e) || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element).closest?.<HTMLAnchorElement>("a[href]");
  if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
  const to = new URL(a.href);
  const here = window.location;
  if (to.origin !== here.origin || (to.pathname === here.pathname && to.search === here.search)) return;
  asked.add(e);
  if (window.confirm(LEAVE_QUESTION)) return;
  e.preventDefault();
  e.stopPropagation();
}

/**
 * While `dirty` (typed, not saved), a reload or tab close gets the browser's own "Leave site?" prompt, and a link to
 * another page of the app asks first. The Back button and `router.push` from a button are not covered. Off otherwise.
 */
export function useUnsavedGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    // Capture on the window: before React sees the click, so a "no" also stops links that navigate themselves.
    window.addEventListener("click", askBeforeLeaving, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("click", askBeforeLeaving, true);
    };
  }, [dirty]);
}
