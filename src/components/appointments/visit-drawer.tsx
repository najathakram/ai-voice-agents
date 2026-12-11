"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { MemberRole } from "@/modules/tenancy/model";
import { CalendarCard } from "./calendar-card";
import { MoveDialog } from "./move-dialog";
import { eventButtonId, MOVE_BUTTON_ID, type VisitVM } from "./model";
import { StatusIcon } from "./visit-style";
import { cardWords, SCREEN, spanLabel, type CardAction } from "./words";

export interface DrawerActions {
  busy: boolean;
  /** Visits with a move in flight. */
  busyIds: ReadonlySet<string>;
  /** `focusUndo`: put focus on the toast's Undo (a move made from the dialog). */
  onMove: (v: VisitVM, startsAt: string, focusUndo?: boolean) => Promise<boolean>;
  onCard: (v: VisitVM, a: CardAction) => void;
  onResolve: (v: VisitVM, choice: "keep" | "cancel") => void;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

/** The visit's side sheet (a full-screen sheet on a phone). One visit, read-only plus Move and the needs-a-person card. */
export function VisitDrawer({
  visit,
  timeZone,
  role,
  wide,
  openerId,
  actions,
  onClose,
}: {
  visit: VisitVM | null;
  timeZone: string;
  role: MemberRole;
  wide: boolean;
  /** The button the drawer was opened from; focus goes back to it. */
  openerId: string | null;
  actions: DrawerActions;
  onClose: () => void;
}) {
  // Keep the last visit on screen while the sheet slides out.
  const [last, setLast] = useState<VisitVM | null>(visit);
  if (visit && visit !== last) setLast(visit);
  const shown = visit ?? last;
  const [movingFor, setMovingFor] = useState<string | null>(null);
  const moving = visit !== null && movingFor === visit.row.id;
  const canAnswer = role === "owner" || role === "manager";

  return (
    <Sheet open={visit !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        data-testid="visit-drawer"
        showCloseButton={false}
        className={wide ? "w-full gap-0 overflow-y-auto sm:max-w-md" : "h-dvh w-full max-w-none gap-0 overflow-y-auto pb-[env(safe-area-inset-bottom)] sm:max-w-none"}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          // A move from the dialog hands focus to the toast's Undo; do not take it back.
          if (document.activeElement?.closest("[data-testid=appointments-toast]")) return;
          const target = (openerId ? document.getElementById(openerId) : null) ?? (shown ? document.getElementById(eventButtonId(shown.row.id)) : null);
          target?.focus();
        }}
      >
        {shown && (
          <>
            <SheetHeader className="pr-16">
              <SheetTitle className="text-lg">{shown.customerName ?? SCREEN.customerNotNamed}</SheetTitle>
              <SheetDescription>{spanLabel(shown.row.startsAt, shown.row.endsAt, timeZone)}</SheetDescription>
            </SheetHeader>
            <SheetClose asChild>
              <Button variant="ghost" className="absolute top-2 right-2 min-h-11 px-3">
                {SCREEN.close}
              </Button>
            </SheetClose>
            <div className="flex flex-col gap-4 p-4">
              <p className="flex items-center gap-2 text-sm font-medium">
                <StatusIcon p={shown.p} />
                <span>{shown.p.label}</span>
                {shown.p.line && <span className="font-normal text-muted-foreground">{shown.p.line}</span>}
              </p>
              {shown.leftover && <CalendarCard words={cardWords(shown.leftover, timeZone)} canAnswer={canAnswer} busy={actions.busy || actions.busyIds.has(shown.row.id)} onAction={(a) => actions.onCard(shown, a)} />}
              {!shown.leftover && shown.row.status === "reconciliation_required" && (
                <div className="flex flex-col gap-2 rounded-lg border border-warning bg-warning-soft p-3">
                  {canAnswer ? (
                    <div className="flex flex-wrap gap-2">
                      <Button className="min-h-11" disabled={actions.busy} onClick={() => actions.onResolve(shown, "keep")}>
                        {SCREEN.keepVisit}
                      </Button>
                      <Button variant="outline" className="min-h-11" disabled={actions.busy} onClick={() => actions.onResolve(shown, "cancel")}>
                        {SCREEN.cancelVisit}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">{SCREEN.staffAsk}</p>
                  )}
                </div>
              )}
              <dl className="flex flex-col gap-3">
                <Row label={SCREEN.drawerWhen!}>{spanLabel(shown.row.startsAt, shown.row.endsAt, timeZone)}</Row>
                <Row label={SCREEN.drawerType!}>{shown.typeName}</Row>
                <Row label={SCREEN.drawerWho!}>{shown.staffName}</Row>
                <Row label={SCREEN.drawerCustomer!}>{shown.customerName ?? SCREEN.customerNotNamed}</Row>
                <Row label={SCREEN.drawerStatus!}>{shown.p.label}</Row>
                {shown.p.drawerLine && <Row label={SCREEN.drawerCalendar!}>{shown.p.drawerLine}</Row>}
              </dl>
              {shown.p.movable && (
                <Button id={MOVE_BUTTON_ID} variant="outline" className="min-h-11 self-start" onClick={() => setMovingFor(shown.row.id)}>
                  {SCREEN.moveButton}
                </Button>
              )}
            </div>
            {moving && visit && (
              <MoveDialog
                visit={visit}
                timeZone={timeZone}
                busy={actions.busy}
                onClose={() => setMovingFor(null)}
                onMove={async (startsAt) => {
                  setMovingFor(null);
                  // The drawer closes too, so the toast and its Undo are reachable (the modal sheet hides them from a screen reader).
                  if (await actions.onMove(visit, startsAt, true)) onClose();
                }}
              />
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
