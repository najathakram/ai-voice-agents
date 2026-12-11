"use client";

import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CardWords, CardAction } from "./words";
import { SCREEN } from "./words";

/**
 * The needs-a-person card of a visit. Owners and managers get the buttons the database accepts for that problem;
 * everyone else reads the same words and is told whom to ask.
 */
export function CalendarCard({
  words,
  canAnswer,
  busy,
  onAction,
}: {
  words: CardWords;
  canAnswer: boolean;
  busy: boolean;
  onAction: (a: CardAction) => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-warning bg-warning-soft p-3 text-sm">
      <p className="flex items-start gap-2 font-medium">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{words.text}</span>
      </p>
      {words.note && <p className="text-muted-foreground">{words.note}</p>}
      {canAnswer ? (
        words.actions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {words.actions.map((a) => (
              <Button key={a.kind} variant={a.kind === "cancel" ? "outline" : "default"} className="min-h-11" disabled={busy} onClick={() => onAction(a)}>
                {a.label}
              </Button>
            ))}
          </div>
        )
      ) : (
        <p className="text-muted-foreground">{SCREEN.staffAsk}</p>
      )}
    </div>
  );
}
