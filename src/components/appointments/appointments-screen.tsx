"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { customerForVisit } from "@/app/(app)/appointments/actions";
import { answerCalendarCard, cancelSlot, confirmSlot, finishSlot, holdSlot, moveSlot, resolveSlot } from "@/modules/scheduling/actions";
import type { VisitActionResult, VisitOk } from "@/modules/scheduling/result";
import { AppointmentsSkeleton } from "./screen-states";
import { appointmentsHref, buildVisits, revokedCounts, type ScreenData, type VisitVM } from "./model";
import { bookVisit } from "./book-visit";
import { NewVisitDialog, type NewVisitInput, type NumberHolder } from "./new-visit-dialog";
import { NeedsALookToggle, DayAgenda, WeekStrip } from "./phone-views";
import { OpenItems } from "./open-items";
import { todayIn, type View } from "./range";
import { ToastHost, type ToastState } from "./toast-host";
import { Toolbar } from "./toolbar";
import { VisitDrawer } from "./visit-drawer";
import {
  EMPTY,
  failedToast,
  movedToast,
  needsALookLabel,
  reasonFor,
  refusedToast,
  revokedBannerText,
  SCREEN,
  setupMissing,
  undoRefusedToast,
  undoneToast,
  type CardAction,
} from "./words";

// The calendar library is only for wide screens: a phone never downloads it.
const DesktopCalendar = dynamic(() => import("./desktop-calendar"), { ssr: false, loading: () => <AppointmentsSkeleton /> });

const WIDE = "(min-width: 1024px)";
function subscribe(onChange: () => void): () => void {
  const mq = window.matchMedia(WIDE);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
/** null until the client knows (the skeleton shows), then exactly one layout is rendered (L-034). */
function useWide(): boolean | null {
  return useSyncExternalStore<boolean | null>(
    subscribe,
    () => window.matchMedia(WIDE).matches,
    () => null,
  );
}

async function safely(call: () => Promise<VisitActionResult>): Promise<VisitActionResult> {
  try {
    return await call();
  } catch {
    return { ok: false, code: "failed" };
  }
}

export function AppointmentsScreen({ data }: { data: ScreenData }) {
  const { query, timeZone, role } = data;
  const router = useRouter();
  const tenantId = useTenantStamp();
  const wide = useWide();
  const needsId = useId();

  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastKey = useRef(0);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [actionBusy, setActionBusy] = useState(false);
  // The screen stays busy until router.refresh() has delivered the new data: until then the old visit (a cancelled one,
  // one at its old time) is still on screen and must not take another action.
  const [refreshing, startRefresh] = useTransition();
  const refresh = useCallback(() => startRefresh(() => router.refresh()), [router]);
  // A refusal because this page is for another business keeps the page as it is: a refresh would swap it for the other business's.
  const refreshUnlessStale = useCallback((res: VisitActionResult) => (res.ok || res.code !== "stale_tenant" ? refresh() : undefined), [refresh]);
  const [needsOpen, setNeedsOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(query.visitId);
  const [openerId, setOpenerId] = useState<string | null>(null);
  const [seenUrlVisit, setSeenUrlVisit] = useState<string | null>(query.visitId);
  if (seenUrlVisit !== query.visitId) {
    setSeenUrlVisit(query.visitId);
    setOpenId(query.visitId);
  }

  const now = useMemo(() => new Date(data.nowIso), [data.nowIso]);
  const visits = useMemo(() => buildVisits({ rows: data.rows, data, now }), [data, now]);
  const openItems = useMemo(() => buildVisits({ rows: data.openRows, data, now }), [data, now]);
  const shownVisits = useMemo(() => visits.filter((v) => !hidden.has(v.row.staffId)), [visits, hidden]);
  const opened = useMemo(() => (openId ? (visits.find((v) => v.row.id === openId) ?? openItems.find((v) => v.row.id === openId) ?? null) : null), [openId, visits, openItems]);
  const revoked = useMemo(() => revokedCounts(data.leftovers, now), [data.leftovers, now]);
  const activeStaff = useMemo(() => data.staff.filter((s) => s.active), [data.staff]);

  // A phone shows a week: a Day address is widened to its week.
  const phoneView: View = query.view === "day" ? "week" : query.view;
  const { view: queryView, date: queryDate, visitId: queryVisit } = query;
  useEffect(() => {
    if (wide === false && queryView === "day") router.replace(appointmentsHref({ view: "week", date: queryDate, visitId: queryVisit }));
  }, [wide, queryView, queryDate, queryVisit, router]);

  const go = useCallback((q: { view: View; date: string; visitId: string | null }) => router.push(appointmentsHref(q), { scroll: false }), [router]);

  const say = useCallback((message: string, undo: (() => void) | null, focusUndo = false) => {
    toastKey.current += 1;
    setToast({ key: toastKey.current, message, undo, focusUndo });
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);

  const open = useCallback(
    (v: VisitVM, opener: string) => {
      setOpenId(v.row.id);
      setOpenerId(opener);
      go({ view: query.view, date: query.date, visitId: v.row.id });
    },
    [go, query.view, query.date],
  );
  const close = useCallback(() => {
    setOpenId(null);
    go({ view: query.view, date: query.date, visitId: null });
  }, [go, query.view, query.date]);

  const undoMove = useCallback(
    async (v: VisitVM, done: VisitOk) => {
      const res = await safely(() => moveSlot({ tenantId, id: v.row.id, startsAt: v.row.startsAt, expectedStartsAt: done.startsAt, expectedStaffId: done.staffId }));
      say(res.ok ? undoneToast(res, timeZone) : undoRefusedToast(res.code, v.staffName), null);
      refreshUnlessStale(res);
    },
    [refreshUnlessStale, say, tenantId, timeZone],
  );

  /** One move, from the dialog, a card or a drag. Shows what the server answered, never what was hoped for. */
  const move = useCallback(
    async (v: VisitVM, startsAt: string, focusUndo = false): Promise<boolean> => {
      setBusyIds((s) => new Set(s).add(v.row.id));
      const res = await safely(() => moveSlot({ tenantId, id: v.row.id, startsAt, expectedStartsAt: v.row.startsAt, expectedStaffId: v.row.staffId }));
      setBusyIds((s) => {
        const next = new Set(s);
        next.delete(v.row.id);
        return next;
      });
      if (res.ok) say(movedToast(res, timeZone), () => void undoMove(v, res), focusUndo);
      else say(refusedToast(res.code, v.row.startsAt, timeZone, v.staffName), null);
      refreshUnlessStale(res);
      return res.ok;
    },
    [refreshUnlessStale, say, tenantId, timeZone, undoMove],
  );

  const answer = useCallback(
    async (v: VisitVM, call: () => Promise<VisitActionResult>) => {
      setActionBusy(true);
      const res = await safely(call);
      setActionBusy(false);
      if (!res.ok) say(reasonFor(res.code, v.staffName), null);
      refreshUnlessStale(res);
    },
    [refreshUnlessStale, say],
  );
  const onCard = useCallback(
    (v: VisitVM, a: CardAction) => {
      if (a.kind === "use_seen") void move(v, a.startsAt);
      else void answer(v, () => answerCalendarCard({ tenantId, id: v.row.id, action: a.kind }));
    },
    [move, answer, tenantId],
  );
  const onResolve = useCallback((v: VisitVM, choice: "keep" | "cancel") => void answer(v, () => resolveSlot({ tenantId, id: v.row.id, choice })), [answer, tenantId]);

  /** Cancel, Mark done or No show: the toast says what the server answered. A finish can be taken back from the toast. */
  const act = useCallback(
    async (v: VisitVM, what: "cancel" | "finish" | "noShow", call: () => Promise<VisitActionResult>, doneText: string): Promise<boolean> => {
      setBusyIds((s) => new Set(s).add(v.row.id));
      const res = await safely(call);
      setBusyIds((s) => {
        const next = new Set(s);
        next.delete(v.row.id);
        return next;
      });
      const undo =
        res.ok && what !== "cancel"
          ? async () => {
              const back = await safely(() => finishSlot({ tenantId, id: v.row.id, outcome: "confirmed" }));
              say(back.ok ? SCREEN.backToBooked! : undoRefusedToast(back.code, v.staffName), null);
              refreshUnlessStale(back);
            }
          : null;
      say(res.ok ? doneText : failedToast(what, res.code, v.staffName), undo, undo !== null);
      refreshUnlessStale(res);
      return res.ok;
    },
    [refreshUnlessStale, say, tenantId],
  );
  const onCancel = useCallback((v: VisitVM) => act(v, "cancel", () => cancelSlot({ tenantId, id: v.row.id }), SCREEN.cancelledToast!), [act, tenantId]);
  const onFinish = useCallback(
    (v: VisitVM, outcome: "completed" | "no_show") => act(v, outcome === "completed" ? "finish" : "noShow", () => finishSlot({ tenantId, id: v.row.id, outcome }), outcome === "completed" ? SCREEN.doneToast! : SCREEN.noShowToast!),
    [act, tenantId],
  );

  /** A new visit: hold, then confirm (see bookVisit). */
  const book = useCallback(
    async (input: NewVisitInput): Promise<boolean | NumberHolder> => {
      setActionBusy(true);
      let contactId = input.contactId;
      if (contactId === "new") {
        const c = await customerForVisit({ tenantId, name: input.name, phone: input.phone, confirmId: input.confirmId }).catch(() => ({ ok: false as const, code: "failed" as const }));
        if (!c.ok) {
          setActionBusy(false);
          if (c.code === "confirm") return { contactId: c.contactId, name: c.name };
          say(c.code === "invalid_phone" ? SCREEN.invalidPhone! : c.code === "stale_tenant" ? STALE_TENANT_TEXT : SCREEN.couldNotSaveCustomer!, null);
          return false;
        }
        contactId = c.contactId;
      }
      const r = await bookVisit(
        {
          hold: (i) => safely(() => holdSlot({ tenantId, ...i, idempotencyKey: crypto.randomUUID() })),
          confirm: (id) => safely(() => confirmSlot({ tenantId, id })),
          cancel: (id) => safely(() => cancelSlot({ tenantId, id })),
        },
        { contactId, staffId: input.staffId, appointmentTypeId: input.appointmentTypeId, startsAt: input.startsAt, siteAddress: input.siteAddress, notes: input.notes },
        timeZone,
        data.staff.find((s) => s.id === input.staffId)?.name,
      );
      setActionBusy(false);
      say(r.toast, null);
      if (r.toast !== STALE_TENANT_TEXT) refresh();
      return r.ok;
    },
    [data.staff, refresh, say, tenantId, timeZone],
  );

  const drawerActions = useMemo(
    () => ({ busy: actionBusy || refreshing, busyIds, onMove: move, onCard, onResolve, onCancel, onFinish }),
    [actionBusy, refreshing, busyIds, move, onCard, onResolve, onCancel, onFinish],
  );

  if (wide === null) return <AppointmentsSkeleton />;

  const today = todayIn(timeZone, now);
  const hasPeople = activeStaff.length > 0;
  const hasTypes = data.types.some((t) => t.active);
  const noSetup = !hasPeople || !hasTypes;
  const missing = setupMissing(role, hasPeople, hasTypes);
  const nothingAtAll = data.rows.length === 0 && data.openRows.length === 0;
  const shownView = wide ? query.view : phoneView;
  const onNavigate = (view: View, date: string) => go({ view, date, visitId: null });
  const onToggleStaff = (id: string) =>
    setHidden((h) => {
      const next = new Set(h);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const counts = new Map<string, number>();
  for (const v of shownVisits) counts.set(v.day, (counts.get(v.day) ?? 0) + 1);
  const dayVisits = shownVisits.filter((v) => v.day === query.date);

  return (
    <div data-testid="appointments-screen" className="flex flex-col gap-4 pb-[env(safe-area-inset-bottom)]">
      {revoked.length > 0 && (
        <div data-testid="revoked-banner" className="flex items-start gap-2 rounded-lg border border-warning bg-warning-soft p-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            {revoked.map((r) => (
              <p key={r.staffName}>{revokedBannerText(r.count, r.staffName)}</p>
            ))}
          </div>
        </div>
      )}
      {data.truncated && <p className="rounded-lg border bg-card p-3 text-sm">{SCREEN.truncated}</p>}

      {noSetup && nothingAtAll ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed bg-card px-6 py-14 text-center text-sm text-muted-foreground">
          <p>{missing.text}</p>
          {missing.link && (
            <Link href="/settings/scheduling" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
              {SCREEN.scheduling}
            </Link>
          )}
        </div>
      ) : (
        <>
          <Toolbar view={shownView} date={query.date} timeZone={timeZone} thisYear={today.slice(0, 4)} wide={wide} staff={activeStaff} hidden={hidden} onToggleStaff={onToggleStaff} onNavigate={onNavigate} onNew={() => setNewOpen(true)} />
          {wide ? (
            <div className="grid grid-cols-[minmax(0,1fr)_18rem] items-start gap-4">
              <div className="flex min-w-0 flex-col gap-2">
                {shownVisits.length === 0 && <p className="text-sm text-muted-foreground">{EMPTY[query.view]}</p>}
                <DesktopCalendar visits={shownVisits} view={query.view} date={query.date} timeZone={timeZone} busy={busyIds} frozen={actionBusy || refreshing} onOpen={open} onDrop={move} />
              </div>
              <OpenItems id={needsId} items={openItems} timeZone={timeZone} onOpen={open} />
            </div>
          ) : (
            // While the toast shows (fixed above the tab bar, up to about two lines tall) the list gets room below it, so the moved visit can be scrolled clear.
            <div className={cn("flex flex-col gap-3", toast && "pb-24")}>
              <WeekStrip date={query.date} today={today} counts={counts} onPick={(d) => onNavigate("week", d)} />
              <div className="flex flex-col gap-2">
                <NeedsALookToggle label={needsALookLabel(openItems.length)} open={needsOpen} controls={needsId} onToggle={() => setNeedsOpen((o) => !o)} />
                {needsOpen && <OpenItems id={needsId} items={openItems} timeZone={timeZone} onOpen={open} />}
              </div>
              <DayAgenda visits={dayVisits} timeZone={timeZone} emptyText={EMPTY.day} onOpen={open} />
            </div>
          )}
        </>
      )}

      <VisitDrawer visit={opened} timeZone={timeZone} role={role} wide={wide} openerId={openerId} now={now} actions={drawerActions} onClose={close} />
      {newOpen && (
        <NewVisitDialog
          types={data.types.filter((t) => t.active)}
          staff={activeStaff}
          timeZone={timeZone}
          defaultDay={query.date}
          busy={actionBusy}
          onClose={() => setNewOpen(false)}
          onBook={async (input) => {
            const r = await book(input);
            if (r === true) setNewOpen(false);
            return r;
          }}
        />
      )}
      <ToastHost toast={toast} onDismiss={dismissToast} focusBlocked={openId !== null} />
    </div>
  );
}

