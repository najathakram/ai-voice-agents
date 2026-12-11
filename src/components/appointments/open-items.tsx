"use client";

import { cn } from "@/lib/utils";
import { openItemButtonId, type VisitVM } from "./model";
import { surfaceFor, StatusIcon, FOCUS_RING } from "./visit-style";
import { EMPTY, SCREEN, whenLabel } from "./words";

/** The visits that need a look: time, customer, label, line. Enter or Space opens the visit. */
export function OpenItems({
  id,
  items,
  timeZone,
  onOpen,
}: {
  id: string;
  items: VisitVM[];
  timeZone: string;
  onOpen: (v: VisitVM, openerId: string) => void;
}) {
  return (
    <section id={id} data-testid="open-items" aria-labelledby={`${id}-title`} className="flex flex-col gap-2 rounded-lg border bg-card p-3">
      <h2 id={`${id}-title`} className="text-sm font-semibold">
        {SCREEN.openItemsTitle}
      </h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{EMPTY.openItems}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((v) => {
            const s = surfaceFor(v.p, v.staffColor);
            const buttonId = openItemButtonId(v.row.id);
            return (
              <li key={v.row.id}>
                <button
                  id={buttonId}
                  type="button"
                  onClick={() => onOpen(v, buttonId)}
                  className={cn("flex min-h-11 w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left text-sm", s.className, FOCUS_RING)}
                  style={s.style}
                >
                  <span className="tabular font-medium">{whenLabel(v.row.startsAt, timeZone)}</span>
                  <span>{v.customerName ?? SCREEN.customerNotNamed}</span>
                  <span className="flex items-center gap-1.5 text-xs">
                    <StatusIcon p={v.p} />
                    <span className="font-medium">{v.p.label}</span>
                    {v.p.line && <span className="text-muted-foreground">{v.p.line}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
