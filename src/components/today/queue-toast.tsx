"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { signInPathFor } from "@/lib/safe-redirect";
import { sessionEnded } from "@/lib/session";
import { gsap, prefersReducedMotion, useGSAP } from "./motion";

export const TOAST_MS = 8000;

export interface ToastState {
  key: number;
  message: string;
  /** Present when the change can be taken back from the toast. */
  undo: boolean;
  /**
   * "failure" marks a change that did not happen: it stays until it is dismissed (nothing waits on a timer to be
   * read). Absent or "success" keeps the 8 second timer.
   */
  kind?: "success" | "failure";
}

/**
 * Status toast above the mobile nav. The progress bar tween IS the 8 second timer; with reduced
 * motion a plain timeout stands in so nothing waits on an animation.
 */
export function QueueToast({
  toast,
  onUndo,
  onDismiss,
}: {
  toast: ToastState;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const tweenRef = useRef<gsap.core.Tween | null>(null);
  const timerRef = useRef<{ id: number | null; startedAt: number; remaining: number }>({
    id: null,
    startedAt: 0,
    remaining: TOAST_MS,
  });
  const held = useRef({ hover: false, focus: false });
  const dismissRef = useRef(onDismiss);
  const [animated] = useState(() => !prefersReducedMotion());
  const sticky = toast.kind === "failure";
  // A change that failed because the session ended must say so (and offer sign-in), never "try again" forever (Q65).
  const [signInHref, setSignInHref] = useState<string | null>(null);

  useEffect(() => {
    if (!sticky) return;
    let live = true;
    void sessionEnded().then((ended) => {
      if (live && ended) setSignInHref(signInPathFor(window.location.pathname, window.location.search));
    });
    return () => {
      live = false;
    };
  }, [sticky]);

  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  const pause = useCallback(() => {
    if (sticky) return;
    if (tweenRef.current) {
      tweenRef.current.pause();
      return;
    }
    const t = timerRef.current;
    if (t.id === null) return;
    window.clearTimeout(t.id);
    t.id = null;
    t.remaining = Math.max(500, t.remaining - (Date.now() - t.startedAt));
  }, [sticky]);

  // Reduced motion: timeout timer (pause and resume by remaining time).
  useEffect(() => {
    if (animated || sticky) return;
    const t = timerRef.current;
    t.startedAt = Date.now();
    t.id = window.setTimeout(() => dismissRef.current(), t.remaining);
    if (boxRef.current?.matches(":hover")) {
      held.current.hover = true;
      pause();
    }
    return () => {
      if (t.id !== null) window.clearTimeout(t.id);
      t.id = null;
    };
  }, [animated, sticky, pause]);

  useGSAP(
    () => {
      if (!animated) return;
      gsap.fromTo(boxRef.current, { y: 16, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.25, ease: "power2.out" });
      if (sticky) return;
      tweenRef.current = gsap.to(barRef.current, {
        scaleX: 0,
        duration: TOAST_MS / 1000,
        ease: "none",
        transformOrigin: "left",
        onComplete: () => dismissRef.current(),
      });
      if (boxRef.current?.matches(":hover")) {
        held.current.hover = true;
        pause();
      }
    },
    { scope: boxRef, dependencies: [animated, sticky] },
  );

  function resume() {
    if (sticky) return;
    if (held.current.hover || held.current.focus) return;
    if (tweenRef.current) {
      tweenRef.current.resume();
      return;
    }
    const t = timerRef.current;
    if (t.id !== null) return;
    t.startedAt = Date.now();
    t.id = window.setTimeout(() => dismissRef.current(), t.remaining);
  }

  return (
    <div
      ref={boxRef}
      role={sticky ? "alert" : undefined}
      onMouseEnter={() => {
        held.current.hover = true;
        pause();
      }}
      onMouseLeave={() => {
        held.current.hover = false;
        resume();
      }}
      onFocus={() => {
        held.current.focus = true;
        pause();
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        held.current.focus = false;
        resume();
      }}
      className="pointer-events-auto relative w-full max-w-md overflow-hidden rounded-lg border bg-card text-card-foreground shadow-lg"
    >
      <div className="flex min-w-0 items-center justify-between gap-3 py-2 pr-2 pl-4">
        <p className="min-w-0 text-sm font-medium">
          {signInHref ? (
            <>
              You have been signed out.{" "}
              <Link href={signInHref} className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                Sign in
              </Link>{" "}
              to continue.
            </>
          ) : (
            toast.message
          )}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {toast.undo && (
            <Button type="button" variant="ghost" className="min-h-11 text-primary" onClick={onUndo}>
              Undo
            </Button>
          )}
          <Button type="button" variant="ghost" className="min-h-11" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      </div>
      {animated && !sticky && <div ref={barRef} aria-hidden="true" className="h-1 w-full origin-left bg-primary" />}
    </div>
  );
}
