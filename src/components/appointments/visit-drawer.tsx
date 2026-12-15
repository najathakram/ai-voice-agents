"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { MemberRole } from "@/modules/tenancy/model";
import { CalendarCard } from "./calendar-card";
import { MoveDialog } from "./move-dialog";
import { eventButtonId, MOVE_BUTTON_ID, type VisitVM } from "./model";
import { StatusIcon } from "./visit-style";
import { cancelAsk, cardWords, SCREEN, spanLabel, type CardAction } from "./words";

export interface DrawerActions {
  busy: boolean;
  /** Visits with a move in flight. */
  busyIds: ReadonlySet<string>;
  /** `focusUndo`: put focus on the toast's Undo (a move made from the dialog). */
  onMove: (v: VisitVM, startsAt: string, focusUndo?: boolean) => Promise<boolean>;
  onCard: (v: VisitVM, a: CardAction) => void;
  onResolve: (v: VisitVM, choice: "keep" | "cancel") => void;
  /** Resolve true when the server did it (the drawer then closes so the toast is reachable). */
  onCancel: (v: VisitVM) => Promise<boolean>;
  onFinish: (v: VisitVM, outcome: "completed" | "no_show") => Promise<boolean>;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

/** Cancel (after a confirm step) and Mark done. Same people as Move: every role. */
function VisitActions({
  visit,
  now,
  confirming,
  busy,
  setConfirming,
  actions,
  onDone,
}: {
  visit: VisitVM;
  now: Date;
  confirming: boolean;
  busy: boolean;
  setConfirming: (on: boolean) => void;
  actions: DrawerActions;
  onDone: () => void;
}) {
  // Keyboard users follow the step: into the question, and back to the button that asked it.
  const keepRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
    else if (was.current) cancelRef.current?.focus();
    was.current = confirming;
  }, [confirming]);
  const { status, startsAt } = visit.row;
  const canCancel = (status === "held" || status === "pending_external" || status === "confirmed") && visit.p.group !== "needs_person";
  const canFinish = status === "confirmed" && visit.p.group !== "needs_person" && Date.parse(startsAt) <= now.getTime();
  if (!canCancel && !canFinish) return null;
  const run = async (call: (v: VisitVM) => Promise<boolean>) => {
    setConfirming(false);
    if (await call(visit)) onDone();
  };
  return (
    <div className="flex flex-col gap-3 px-4 pb-4">
      {confirming ? (
        <div role="group" aria-label={SCREEN.cancelThis} className="flex flex-col gap-2 rounded-lg border border-warning bg-warning-soft p-3">
          <p className="text-sm">{cancelAsk(visit.customerName ?? SCREEN.customerNotNamed!)}</p>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" disabled={busy} onClick={() => void run(actions.onCancel)}>
              {SCREEN.yesCancel}
            </Button>
            <Button ref={keepRef} variant="outline" className="min-h-11" onClick={() => setConfirming(false)}>
              {SCREEN.keepIt}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {canFinish && (
            <>
              <Button className="min-h-11" disabled={busy} onClick={() => void run((v) => actions.onFinish(v, "completed"))}>
                {SCREEN.markDone}
              </Button>
              <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => void run((v) => actions.onFinish(v, "no_show"))}>
                {SCREEN.noShow}
              </Button>
            </>
          )}
          {canCancel && (
            <Button ref={cancelRef} variant="outline" className="min-h-11" disabled={busy} onClick={() => setConfirming(true)}>
              {SCREEN.cancelThis}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** The visit's side sheet (a full-screen sheet on a phone). One visit, read-only plus Move, Cancel, Mark done and the needs-a-person card. */
export function VisitDrawer({
  visit,
  timeZone,
  role,
  wide,
  openerId,
  now,
  actions,
  onClose,
}: {
  visit: VisitVM | null;
  timeZone: string;
  role: MemberRole;
  wide: boolean;
  /** The button the drawer was opened from; focus goes back to it. */
  openerId: string | null;
  /** When the server built the page (decides whether a visit's time has passed). */
  now: Date;
  actions: DrawerActions;
  onClose: () => void;
}) {
  // Keep the last visit on screen while the sheet slides out.
  const [last, setLast] = useState<VisitVM | null>(visit);
  if (visit && visit !== last) setLast(visit);
  const shown = visit ?? last;
  const [movingFor, setMovingFor] = useState<string | null>(null);
  const moving = visit !== null && movingFor === visit.row.id;
  const [confirmingFor, setConfirmingFor] = useState<string | null>(null);
  const confirming = visit !== null && confirmingFor === visit.row.id;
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
                <Row label={SCREEN.drawerCustomer!}>
                  {shown.customerId && shown.customerName ? (
                    <Link href={`/customers?c=${shown.customerId}`} className="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
                      {shown.customerName}
                    </Link>
                  ) : (
                    SCREEN.customerNotNamed
                  )}
                </Row>
                {shown.customerPhone && <Row label={SCREEN.drawerPhone!}>{shown.customerPhone}</Row>}
                {shown.row.siteAddress && <Row label={SCREEN.drawerAddress!}>{shown.row.siteAddress}</Row>}
                {shown.row.notes && <Row label={SCREEN.drawerNotes!}><span className="whitespace-pre-wrap">{shown.row.notes}</span></Row>}
                <Row label={SCREEN.drawerStatus!}>{shown.p.label}</Row>
                {shown.p.drawerLine && <Row label={SCREEN.drawerCalendar!}>{shown.p.drawerLine}</Row>}
              </dl>
              {shown.p.movable && (
                <Button id={MOVE_BUTTON_ID} variant="outline" className="min-h-11 self-start" onClick={() => setMovingFor(shown.row.id)}>
                  {SCREEN.moveButton}
                </Button>
              )}
            </div>
            {visit && <VisitActions visit={visit} now={now} confirming={confirming} busy={actions.busy || actions.busyIds.has(visit.row.id)} setConfirming={(on) => setConfirmingFor(on ? visit.row.id : null)} actions={actions} onDone={onClose} />}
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
