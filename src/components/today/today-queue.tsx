"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { SignedOutNotice } from "@/components/session/signed-out-notice";
import { recordSignal } from "@/lib/signals";
import { sessionEnded } from "@/lib/session";
import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { setFollowUpMany, undoFollowUpMany } from "@/modules/calls/actions";
import type { TodayTab } from "@/modules/calls/queries";
import type { FollowUpStatus } from "@/modules/calls/types";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";
import { CountHeadline } from "./count-headline";
import { todayHref } from "./href";
import type { TodayState } from "./live";
import { gsap, prefersReducedMotion, useGSAP } from "./motion";
import { QueueCard, queueLinkId, type QueueItem } from "./queue-card";
import { QueueToast, type ToastState } from "./queue-toast";

export interface TodayActions {
  /** Change the follow-up status of one or more calls with the queue's optimistic removal, toast and undo. */
  change: (targets: { id: string; previous: FollowUpStatus }[], next: FollowUpStatus, label: string) => void;
  /** Show another call in the pane (the same as choosing its card). */
  open: (callId: string, href: string) => void;
  /** Ids of the calls whose change is being saved. */
  changingIds: string[];
  /** Say something in the screen's one status region, with an Undo when `undo` is given (true when it worked). */
  notify: (message: string, opts?: { undo?: () => Promise<boolean>; focusAfter?: () => void }) => void;
}

const TodayActionsContext = createContext<TodayActions | null>(null);

/** Null outside Today (the standalone call page), where the caller handles its own save. */
export function useTodayActions(): TodayActions | null {
  return useContext(TodayActionsContext);
}

/** The call the highlighted card names (updates the moment a card is chosen, before the page data arrives). */
const SelectedCallContext = createContext<string | null | undefined>(undefined);

function DetailLoading() {
  return (
    <div className="flex flex-col gap-4" aria-label="Loading call">
      <Skeleton className="h-10 w-64 max-w-full" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

/**
 * Wraps the server-rendered detail of ONE call. It shows that call only while it is the call the highlighted
 * card names; in any other moment (the next call's data is still on its way, or an older page is still on
 * screen) it shows a loading state, so the pane can never sit on a call other than the selected one and its
 * buttons can never act on a call the person did not pick. `data-call-id` is the call the pane shows.
 */
export function DetailFrame({ callId, children }: { callId: string; children: React.ReactNode }) {
  const selected = useContext(SelectedCallContext);
  if (selected !== undefined && selected !== callId) return <DetailLoading />;
  return (
    <div data-call-id={callId} className="min-w-0">
      {children}
    </div>
  );
}

const FAILED = "That change could not be saved. Try again.";

/** What an Undo that goes through the list save reports: how many calls went back and how many were left as they are. */
interface UndoOutcome {
  ok: boolean;
  restored: number;
  skipped: number;
  staleTenant?: true;
}

function skippedMessage(n: number): string {
  return n === 1 ? "1 call was changed by someone else and was left as it is." : `${n} calls were changed by someone else and were left as they are.`;
}

const TABS: { tab: TodayTab; label: string }[] = [
  { tab: "needs", label: "Needs you" },
  { tab: "handled", label: "Handled" },
  { tab: "all", label: "All" },
];

export interface TodayQueueProps {
  tab: TodayTab;
  q: string;
  searching: boolean;
  /** q is non-empty but has fewer than 3 digits. */
  shortQuery: boolean;
  /** Callers who need you. */
  needsCount: number;
  answered7d: number;
  /** See `todayState`. */
  state: TodayState;
  /** The business has at least one call, listed here or not. */
  anyCalls: boolean;
  /** The shared "Updated 11:02" line. */
  updated?: React.ReactNode;
  items: QueueItem[];
  truncated: boolean;
  selectedId: string | null;
  /** The URL names a call with `call=` (opens the detail view on a phone). */
  explicit: boolean;
  /** The URL names the call the desktop pane shows with `pane=` (does not open the detail view on a phone). */
  pinned: boolean;
  /** The detail pane content, rendered on the server. */
  children: React.ReactNode;
}

function CheckDraw() {
  const ref = useRef<SVGPathElement>(null);
  useGSAP(
    () => {
      if (prefersReducedMotion() || !ref.current) return;
      gsap.from(ref.current, { strokeDashoffset: 1, duration: 0.5, ease: "power2.out" });
    },
    { dependencies: [] },
  );
  return (
    <svg viewBox="0 0 24 24" className="size-8 text-success" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path ref={ref} d="M5 13l4 4L19 7" pathLength={1} strokeDasharray={1} strokeDashoffset={0} />
    </svg>
  );
}

export function TodayQueue(props: TodayQueueProps) {
  const { tab, q, searching, shortQuery, needsCount, answered7d, state, anyCalls, updated, items, truncated, selectedId, explicit, pinned, children } = props;
  const router = useRouter();
  const tenantId = useTenantStamp();
  const [, startTransition] = useTransition();
  const [optimisticSelected, setOptimisticSelected] = useOptimistic(selectedId);
  const [leaving, markLeaving] = useOptimistic<string[], string>([], (state, id) => [...state, id]);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [changingIds, setChangingIds] = useState<string[]>([]);
  const [signedOut, setSignedOut] = useState(false);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const toastWrapRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const toastKey = useRef(0);
  const undoRef = useRef<{ run: () => Promise<boolean | UndoOutcome>; focusAfter?: () => void } | null>(null);
  const placedOnce = useRef(false);
  const listKey = useRef(`${tab}|${q}`);
  const paneKey = useRef(selectedId);
  const prevLeaving = useRef<Set<string>>(new Set());

  const willLeave = (next: FollowUpStatus) =>
    !searching && ((tab === "needs" && next === "done") || (tab === "handled" && next === "needs_action"));

  // 1. Tab indicator pill. Set without animation on mount, slides afterwards, follows resizes.
  useGSAP(
    () => {
      const nav = tabsRef.current;
      const pill = pillRef.current;
      if (!nav || !pill) return;
      const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
      nav.dataset.ready = "true";
      if (!active) {
        gsap.set(pill, { autoAlpha: 0 });
        return;
      }
      const to = { x: active.offsetLeft, width: active.offsetWidth, autoAlpha: 1 };
      const visible = Number(gsap.getProperty(pill, "opacity")) > 0;
      if (placedOnce.current && visible && !prefersReducedMotion()) {
        gsap.to(pill, { ...to, duration: 0.35, ease: "power3.out", overwrite: true });
      } else {
        gsap.set(pill, to);
      }
      placedOnce.current = true;
    },
    { scope: tabsRef, dependencies: [tab, searching] },
  );

  useGSAP((_, contextSafe) => {
    const nav = tabsRef.current;
    const pill = pillRef.current;
    if (!nav || !pill || !contextSafe) return;
    let lastWidth = nav.offsetWidth;
    const onResize = contextSafe(() => {
      const width = nav.offsetWidth;
      if (width === lastWidth) return;
      lastWidth = width;
      const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (active) gsap.set(pill, { x: active.offsetLeft, width: active.offsetWidth });
    });
    const ro = new ResizeObserver(onResize);
    ro.observe(nav);
    return () => ro.disconnect();
  }, { scope: tabsRef, dependencies: [] });

  // 2. List rises in when the tab or the search changes (never on first paint).
  useGSAP(
    () => {
      const key = `${tab}|${q}`;
      if (listKey.current === key) return;
      listKey.current = key;
      if (prefersReducedMotion()) return;
      const cards = gsap.utils.toArray<HTMLElement>("[data-queue-card]", listRef.current).slice(0, 12);
      if (cards.length === 0) return;
      gsap.fromTo(
        cards,
        { y: 8, autoAlpha: 0 },
        { y: 0, autoAlpha: 1, duration: 0.3, stagger: 0.03, ease: "power2.out", clearProps: "transform,opacity,visibility" },
      );
    },
    { scope: listRef, dependencies: [tab, q] },
  );

  // 3. A leaving card collapses; when it stops leaving its inline styles are cleared.
  const leavingKey = leaving.join(",");
  useGSAP(
    () => {
      const now = new Set(leaving);
      const card = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-queue-card="${id}"]`) ?? null;
      for (const id of prevLeaving.current) {
        if (now.has(id)) continue;
        const el = card(id);
        if (el) {
          gsap.killTweensOf(el);
          gsap.set(el, { clearProps: "height,opacity,visibility,overflow" });
        }
      }
      for (const id of now) {
        if (prevLeaving.current.has(id)) continue;
        const el = card(id);
        if (!el) continue;
        if (prefersReducedMotion()) gsap.set(el, { height: 0, autoAlpha: 0, overflow: "hidden" });
        else gsap.to(el, { height: 0, autoAlpha: 0, overflow: "hidden", duration: 0.28, ease: "power2.inOut" });
      }
      prevLeaving.current = now;
    },
    { scope: listRef, dependencies: [leavingKey] },
  );

  // 4. Detail swap.
  useGSAP(
    () => {
      if (paneKey.current === selectedId) return;
      paneKey.current = selectedId;
      if (!selectedId || prefersReducedMotion() || !paneRef.current) return;
      gsap.fromTo(
        paneRef.current,
        { autoAlpha: 0, y: 6 },
        { autoAlpha: 1, y: 0, duration: 0.22, ease: "power2.out", clearProps: "transform,opacity,visibility" },
      );
    },
    { dependencies: [selectedId] },
  );

  // R1: a pane that shows a call the URL does not name records it in the URL (replace: no history entry, no scroll,
  // no focus move), so a refresh re-renders that call even when a newer one has arrived on top. `pane=` pins the
  // desktop pane only; `call=` would also open the detail view on a phone. P30: this is history.replaceState, not
  // router.replace. The page already shows this call, so nothing needs fetching; a router navigation here is a server
  // fetch, and a connection lost just after load turned it into a full load that the worker answers with /offline.
  // Next syncs useSearchParams with replaceState, so the URL and the app's view of it stay together.
  useEffect(() => {
    if (explicit || pinned || selectedId === null) return;
    // null state: Next copies its own internal state and syncs the router; passing the old state object skips that sync.
    window.history.replaceState(null, "", todayHref({ tab, q, pane: selectedId }));
  }, [explicit, pinned, selectedId, tab, q]);

  function showToast(message: string, undo: boolean, kind: "success" | "failure" = "success") {
    toastKey.current += 1;
    // A failure stays until dismissed and is announced assertively (A9, C5); success keeps its timing.
    setToast({ key: toastKey.current, message, undo, kind });
  }

  function focusAfter(id: string) {
    const index = items.findIndex((i) => i.id === id);
    const staying = items.filter((i) => i.id !== id && !leaving.includes(i.id));
    const next = staying.find((i) => items.indexOf(i) > index) ?? staying[staying.length - 1];
    const target = next ? document.getElementById(queueLinkId(next.id)) : headingRef.current;
    target?.focus();
  }

  function change(targets: { id: string; previous: FollowUpStatus }[], next: FollowUpStatus, label: string) {
    void label;
    const ids = targets.map((t) => t.id);
    const card = items.find((i) => i.ids.some((id) => ids.includes(id)));
    // The card goes only when every call it stands for is changing.
    const leave = willLeave(next) && card !== undefined && card.ids.every((id) => ids.includes(id));
    const fromDetail = Boolean(paneRef.current?.contains(document.activeElement));
    setChangingIds((cur) => [...cur, ...ids]);
    startTransition(async () => {
      if (leave && card) markLeaving(card.id);
      // One save for the whole card: every call changes or none does, so there is nothing to put back by hand.
      let ended = false;
      let result: Awaited<ReturnType<typeof setFollowUpMany>> = { ok: false, changed: [] };
      try {
        result = await setFollowUpMany(tenantId, ids, next);
      } catch {
        result = { ok: false, changed: [] };
      }
      if (!result.ok && (await sessionEnded())) ended = true;
      setChangingIds((cur) => cur.filter((id) => !ids.includes(id)));
      if (!result.ok) {
        undoRef.current = null;
        recordSignal("save_failed", "today", "call.follow_up");
        if (ended) {
          setToast(null);
          setSignedOut(true);
        } else showToast(result.staleTenant ? STALE_TENANT_TEXT : FAILED, false, "failure");
        return;
      }
      setSignedOut(false);
      // Undo sends back exactly the calls this save changed, and only those still in the state it left them in.
      const changed = result.changed;
      undoRef.current = { run: () => undoFollowUpMany(tenantId, changed, next) };
      showToast(next === "done" ? "Marked done." : "Moved to Needs you.", true);
      if (fromDetail && leave) headingRef.current?.focus();
      // The pane showed a call that has just been dealt with: let the choice go back to the top of the list.
      // `pinned` comes from the server and replaceState does not re-render, so the pane recorded after load is read
      // from the live URL.
      const paneInUrl = new URLSearchParams(window.location.search).has("pane");
      if ((explicit || pinned || paneInUrl) && selectedId !== null && ids.includes(selectedId)) router.replace(todayHref({ tab, q }), { scroll: false });
    });
  }

  function onCardDone(item: QueueItem) {
    if (willLeave("done")) focusAfter(item.id);
    else document.getElementById(queueLinkId(item.id))?.focus();
    change(item.open.map((c) => ({ id: c.id, previous: c.followUpStatus })), "done", item.number);
  }

  function onUndo() {
    const u = undoRef.current;
    if (!u) return;
    undoRef.current = null;
    (u.focusAfter ?? (() => headingRef.current?.focus()))();
    setToast(null);
    startTransition(async () => {
      let outcome: UndoOutcome = { ok: false, restored: 0, skipped: 0 };
      try {
        const r = await u.run();
        outcome = typeof r === "boolean" ? { ok: r, restored: 0, skipped: 0 } : r;
      } catch {
        outcome = { ok: false, restored: 0, skipped: 0 };
      }
      if (outcome.ok) {
        recordSignal("undo_used", "today", "call.undo");
        showToast(outcome.skipped === 0 ? "Put back." : outcome.restored > 0 ? `Put back. ${skippedMessage(outcome.skipped)}` : skippedMessage(outcome.skipped), false);
      } else {
        recordSignal("undo_refused", "today", "call.undo");
        undoRef.current = u;
        showToast(outcome.staleTenant ? STALE_TENANT_TEXT : FAILED, true, "failure");
      }
    });
  }

  function notify(message: string, opts?: { undo?: () => Promise<boolean>; focusAfter?: () => void; failure?: boolean }) {
    undoRef.current = opts?.undo ? { run: opts.undo, focusAfter: opts.focusAfter } : null;
    showToast(message, Boolean(opts?.undo), opts?.failure ? "failure" : "success");
  }

  function dismissToast() {
    if (toastWrapRef.current?.contains(document.activeElement)) headingRef.current?.focus();
    setToast(null);
  }

  function openCall(callId: string, href: string) {
    const desktop = window.matchMedia("(min-width: 1024px)").matches;
    startTransition(() => {
      setOptimisticSelected(callId);
      router.push(href, { scroll: !desktop });
    });
  }

  function onSelect(e: React.MouseEvent<HTMLAnchorElement>, item: QueueItem, href: string) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openCall(item.id, href);
  }

  const hasDetail = selectedId !== null;
  // A card was chosen but its page data has not arrived: the pane on screen is still the previous call's.
  const paneLoading = optimisticSelected !== selectedId;
  const searchCount = items.length;

  return (
    <TodayActionsContext.Provider value={{ change, open: openCall, changingIds, notify }}>
      <SelectedCallContext.Provider value={optimisticSelected}>
      <div className="flex flex-col gap-6">
        {signedOut && <SignedOutNotice />}
        <CountHeadline count={needsCount} answered7d={answered7d} state={state} updated={updated} headingRef={headingRef} />

        <div className={cn("flex-col gap-3", explicit ? "hidden lg:flex" : "flex")}>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <nav
              ref={tabsRef}
              aria-label="Show calls"
              className="group relative inline-flex w-fit max-w-full rounded-lg border bg-card p-1"
            >
              <span ref={pillRef} aria-hidden="true" className="absolute top-1 bottom-1 left-0 rounded-md bg-primary opacity-0" />
              {TABS.map((t) => {
                const active = !searching && tab === t.tab;
                return (
                  <Link
                    key={t.tab}
                    href={todayHref({ tab: t.tab })}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative z-10 inline-flex min-h-11 whitespace-nowrap items-center gap-2 rounded-md px-4 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      active
                        ? "bg-primary text-primary-foreground group-data-[ready=true]:bg-transparent"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t.label}
                    {t.tab === "needs" && <span className="tabular">{needsCount}</span>}
                  </Link>
                );
              })}
            </nav>

            <form role="search" action="/" method="get" className="flex min-w-0 items-end gap-2">
              {tab !== "needs" && <input type="hidden" name="tab" value={tab} />}
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <label htmlFor="today-q" className="text-sm font-medium">Search by caller number</label>
                <Input key={q} id="today-q" name="q" defaultValue={q} inputMode="tel" placeholder="e.g. 555 0100" className="h-11 lg:w-56" />
              </div>
              <Button type="submit" variant="outline" className="min-h-11">Search</Button>
            </form>
          </div>

          {searching && searchCount > 0 && (
            <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
              <span>
                {truncated
                  ? "More than 50 matches in all calls"
                  : `${searchCount} ${searchCount === 1 ? "match" : "matches"} in all calls`}
              </span>
              <Link href={todayHref({ tab })} className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                Clear search
              </Link>
            </p>
          )}
          {shortQuery && <p className="text-sm text-muted-foreground">Enter at least 3 digits of the number.</p>}
        </div>

        <div className={cn("grid gap-6", hasDetail && "lg:grid-cols-[22rem_minmax(0,1fr)]")}>
          <section aria-label="Calls" className={cn("min-w-0", explicit && "hidden lg:block")}>
            {items.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed bg-card px-6 py-12 text-center">
                {searching ? (
                  <>
                    <p className="font-medium">No calls match that number.</p>
                    <Link href={todayHref({ tab })} className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                      Clear search
                    </Link>
                  </>
                ) : tab === "needs" && (state === "live" || anyCalls) ? (
                  <>
                    {state === "live" && <CheckDraw />}
                    {state !== "stopped" && <p className="font-medium">Nobody is waiting on you.</p>}
                    {state === "live" && <p className="text-sm text-muted-foreground">New calls that need you will show up here.</p>}
                    <Link href={todayHref({ tab: "handled" })} className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                      See handled calls
                    </Link>
                  </>
                ) : tab === "handled" ? (
                  <p className="font-medium">No handled calls in the last 7 days.</p>
                ) : (
                  <>
                    {/* A stopped business's callers hear the holding line and are not stored, so "yet" would not be true. */}
                    <p className="font-medium">{state === "stopped" ? "No calls to show." : "No calls yet."}</p>
                    {state !== "stopped" && <p className="text-sm text-muted-foreground">They appear here a few seconds after each call ends.</p>}
                  </>
                )}
              </div>
            ) : (
              <ul ref={listRef} className="flex flex-col" aria-label="Calls">
                {items.map((item) => (
                  <QueueCard
                    key={item.id}
                    item={item}
                    href={todayHref({ tab, q, call: item.id })}
                    selected={optimisticSelected !== null && item.ids.includes(optimisticSelected)}
                    leaving={leaving.includes(item.id)}
                    onSelect={onSelect}
                    onDone={onCardDone}
                  />
                ))}
              </ul>
            )}
            {truncated && (
              <p className="flex flex-wrap items-center gap-x-3 pt-2 text-sm text-muted-foreground">
                <span>Showing the 50 most recent.</span>
                <Link href="/calls" className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  See all calls
                </Link>
              </p>
            )}
          </section>

          {hasDetail && (
            <section className={cn("min-w-0 flex-col gap-2 lg:sticky lg:top-20 lg:self-start", explicit ? "flex" : "hidden lg:flex")}>
              <Link
                href={todayHref({ tab, q })}
                className="inline-flex min-h-11 w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:hidden"
              >
                <ArrowLeft className="size-4" aria-hidden="true" /> Back to Today
              </Link>
              <div
                ref={paneRef}
                tabIndex={0}
                role="region"
                aria-label="Call details"
                aria-busy={paneLoading}
                className="min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:max-h-[calc(100svh-6.5rem)] lg:overflow-y-auto"
              >
                {paneLoading && <DetailLoading />}
                {/* Hidden by this component (not by the streamed child, which can still be hydrating): never another call. */}
                <div hidden={paneLoading}>{children}</div>
              </div>
            </section>
          )}
        </div>
      </div>

      <div ref={toastWrapRef} role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6">
        {toast && <QueueToast key={toast.key} toast={toast} onUndo={onUndo} onDismiss={dismissToast} />}
      </div>
      </SelectedCallContext.Provider>
    </TodayActionsContext.Provider>
  );
}
