"use client";

import { useRef } from "react";
import { gsap, prefersReducedMotion, useGSAP } from "./motion";

/** The page heading. The count rises and fades in when it changes (never on first paint). */
export function CountHeadline({
  count,
  answered7d,
  live,
  updated,
  headingRef,
}: {
  /** Callers who need you (one per number; withheld calls count one each). */
  count: number;
  answered7d: number;
  /** The business is taking calls. False while it is still being set up: "all caught up" would claim a receptionist that is not answering. */
  live: boolean;
  /** The "Updated 11:02" line, rendered by the shared refresh component. */
  updated?: React.ReactNode;
  headingRef: React.Ref<HTMLHeadingElement>;
}) {
  const numRef = useRef<HTMLSpanElement>(null);
  const prev = useRef(count);

  useGSAP(
    () => {
      if (prev.current === count) return;
      prev.current = count;
      const el = numRef.current;
      if (!el || prefersReducedMotion()) return;
      gsap.fromTo(el, { y: 6, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.25, ease: "power2.out", clearProps: "transform,opacity,visibility" });
    },
    { dependencies: [count] },
  );

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h1 ref={headingRef} tabIndex={-1} className="text-display focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        {count === 0 ? (
          <span ref={numRef} className="inline-block">{live ? "You are all caught up" : "Your receptionist is not answering calls yet"}</span>
        ) : (
          <>
            <span ref={numRef} className="tabular inline-block">{count}</span> {count === 1 ? "caller needs you" : "callers need you"}
          </>
        )}
      </h1>
      <p className="text-meta text-muted-foreground">
        {live || count > 0
          ? `${answered7d} ${answered7d === 1 ? "call" : "calls"} answered in the last 7 days.`
          : "Finish setup to go live. Calls will show here after that."}
      </p>
      {updated}
    </div>
  );
}
