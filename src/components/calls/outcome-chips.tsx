"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface OutcomeChip {
  value: string;
  label: string;
  href: string;
  active: boolean;
}

/**
 * The outcome filter. On a phone it is one row that scrolls sideways, with a fade at the edge where more chips
 * wait; from the tablet width up it wraps. Every chip is a link, so Tab reaches all of them and the browser scrolls
 * the focused one into view. Labels never break across lines.
 */
export function OutcomeChips({ chips }: { chips: OutcomeChip[] }) {
  const ref = useRef<HTMLElement>(null);
  const [moreRight, setMoreRight] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setMoreRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  // The chosen chip starts in view, so a person never opens the page looking at a row that hides their filter.
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, []);

  return (
    <div className="relative">
      <nav ref={ref} aria-label="Filter calls by outcome" className="flex gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible md:pb-0">
        {chips.map((f) => (
          <Link
            key={f.value}
            href={f.href}
            aria-current={f.active ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              f.active ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            {f.label}
          </Link>
        ))}
      </nav>
      <span
        aria-hidden="true"
        data-testid="chips-more"
        className={cn("pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-transparent md:hidden", moreRight ? "block" : "hidden")}
      />
    </div>
  );
}
