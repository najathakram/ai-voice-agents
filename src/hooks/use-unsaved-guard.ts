import { useEffect } from "react";

/** While `dirty` (typed, not saved), a reload or tab close gets the browser's own "Leave site?" prompt. Off otherwise. */
export function useUnsavedGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
}
