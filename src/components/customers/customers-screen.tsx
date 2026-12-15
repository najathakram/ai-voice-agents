"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from "react";
import { ArrowLeft } from "lucide-react";
import { ExportDialog } from "@/components/calls/export-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { gsap, prefersReducedMotion, useGSAP } from "@/components/today/motion";
import { QueueToast, type ToastState } from "@/components/today/queue-toast";
import { cn } from "@/lib/utils";
import type { ActionResult } from "@/modules/customers/result";
import { searchSummary } from "@/modules/customers/search";
import { recordSignal } from "@/lib/signals";
import { sessionEnded } from "@/lib/session";
import { failureMessage, undoFailure } from "./messages";
import { CustomerActionsProvider, type CustomerActions, type PerformOptions } from "./context";
import { AddCustomer } from "./add-customer";
import { CustomerRow, rowLinkId } from "./customer-row";
import { customersHref, type CustomerFilter } from "./href";
import type { RowVM } from "./model";


export interface CustomersScreenProps {
  filter: CustomerFilter;
  q: string;
  searching: boolean;
  needsCount: number;
  today: string;
  rows: RowVM[];
  truncated: boolean;
  selectedId: string | null;
  /** The URL names a customer (as opposed to defaulting to the first row). */
  explicit: boolean;
  /** Owners and managers get the Export button; the route checks the role again. */
  canExport: boolean;
  /** For the export dialog's "Times are in ..." line. */
  zoneLabel: string;
  /** The detail pane content, rendered on the server. */
  children: React.ReactNode;
}

/** A toast, and whose change it reports (so it can say so when another customer is open by the time it is read). */
type ShownToast = ToastState & { customer: Subject | null; named: string };
type Subject = { id: string; label: string };

const link =
  "inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export function CustomersScreen(props: CustomersScreenProps) {
  const { filter, q, searching, needsCount, today, rows, truncated, selectedId, explicit, canExport, zoneLabel, children } = props;
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [optimisticSelected, setOptimisticSelected] = useOptimistic(selectedId);
  const [toast, setToast] = useState<ShownToast | null>(null);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const toastWrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const toastKey = useRef(0);
  const undoRef = useRef<(() => Promise<ActionResult>) | null>(null);
  const undoRefusedRef = useRef<string | undefined>(undefined);
  const undoSubjectRef = useRef<Subject | null>(null);
  const listKey = useRef(`${filter}|${q}`);
  const paneKey = useRef(selectedId);
  // Below lg the list is replaced by the detail, so the row that was activated disappears: focus follows to the detail.
  const focusPane = useRef(false);
  // "Back to customers": the row that was open gets focus once the list is back on screen (not after a fixed delay).
  const restoreRow = useRef<string | null>(null);

  // The list rises in when the chip or the search changes (never on first paint).
  useGSAP(
    () => {
      const key = `${filter}|${q}`;
      if (listKey.current === key) return;
      listKey.current = key;
      if (prefersReducedMotion()) return;
      const cards = gsap.utils.toArray<HTMLElement>("[data-customer-row]", listRef.current).slice(0, 12);
      if (cards.length === 0) return;
      gsap.fromTo(
        cards,
        { y: 8, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.3, stagger: 0.03, ease: "power2.out", clearProps: "transform,opacity" },
      );
    },
    { scope: listRef, dependencies: [filter, q] },
  );

  // Detail swap.
  useGSAP(
    () => {
      if (paneKey.current === selectedId) return;
      paneKey.current = selectedId;
      if (!selectedId || prefersReducedMotion() || !paneRef.current) return;
      // Opacity only: autoAlpha would set visibility:hidden for a moment, and a hidden pane cannot take focus.
      gsap.fromTo(
        paneRef.current,
        { opacity: 0, y: 6 },
        { opacity: 1, y: 0, duration: 0.22, ease: "power2.out", clearProps: "transform,opacity" },
      );
    },
    { dependencies: [selectedId] },
  );

  useEffect(() => {
    if (focusPane.current && explicit && paneRef.current) {
      focusPane.current = false;
      paneRef.current.focus({ preventScroll: true });
    }
  }, [explicit, selectedId]);

  // Opened by default (no c= in the URL) on a desktop width: pin that customer in the URL at once, so a refresh after
  // any action keeps the same customer open even when it leaves the "Needs you today" list. No history entry, no scroll.
  // A row picked before this ran (a click replayed while the page woke up) has its own navigation under way, and that
  // one must win: the pin would otherwise replace it.
  const picked = useRef(false);
  useEffect(() => {
    if (explicit) picked.current = false;
    if (explicit || !selectedId || picked.current) return;
    if (!window.matchMedia("(min-width: 1024px)").matches) return;
    router.replace(customersHref({ filter, q, c: selectedId }), { scroll: false });
  }, [explicit, selectedId, filter, q, router]);

  useEffect(() => {
    if (explicit || !restoreRow.current) return;
    const id = restoreRow.current;
    restoreRow.current = null;
    (document.getElementById(rowLinkId(id)) ?? headingRef.current)?.focus();
  }, [explicit]);

  const showToast = useCallback((message: string, undo: boolean, customer: Subject | null = null, named?: string, kind: ToastState["kind"] = "success") => {
    toastKey.current += 1;
    setToast({ key: toastKey.current, message, undo, kind, customer, named: named ?? message.replace(/\.$/, "") });
  }, []);

  const [ownVersions, setOwnVersions] = useState<Record<string, ReadonlySet<number>>>({});
  const undoJobRef = useRef<string | null>(null);
  const noteVersion = useCallback((job: string | undefined, result: object) => {
    const v = (result as { version?: unknown }).version;
    if (job && typeof v === "number") setOwnVersions((m) => ({ ...m, [job]: new Set([...(m[job] ?? []), v]) }));
  }, []);

  const perform = useCallback(
    async function perform<T extends object>(op: () => Promise<ActionResult<T>>, opts: PerformOptions<T>): Promise<ActionResult<T>> {
      let result: ActionResult<T>;
      try {
        result = await op();
      } catch {
        result = { ok: false, code: "failed" };
      }
      if (!result.ok) {
        recordSignal("save_failed", "customers", "customer.change");
        // A failure with no answer from the server: ask whether the session is gone (the typed text stays where it is).
        if (result.code === "failed" && (await sessionEnded())) {
          undoRef.current = null;
          showToast(failureMessage("signed_out"), false, null, undefined, "failure");
          return { ok: false, code: "signed_out" };
        }
        if (!opts.quietFail) {
          undoRef.current = null;
          showToast(failureMessage(result.code), false, null, undefined, "failure");
        }
        return result;
      }
      noteVersion(opts.job, result);
      undoJobRef.current = opts.job ?? null;
      const back = opts.undo ? opts.undo(result) : null;
      undoRef.current = back;
      undoRefusedRef.current = opts.undoRefused;
      undoSubjectRef.current = opts.customer ?? null;
      showToast(typeof opts.success === "function" ? opts.success(result) : opts.success, back !== null, opts.customer ?? null, opts.named);
      return result;
    },
    [showToast, noteVersion],
  );

  const openJob = useCallback(
    (jobId: string) => {
      if (!selectedId) return;
      startTransition(() => {
        router.replace(customersHref({ filter, q, c: selectedId, j: jobId }), { scroll: false });
      });
    },
    [router, filter, q, selectedId],
  );

  const actions = useMemo<CustomerActions>(() => ({ perform, openJob, ownVersions, focusHeading: () => headingRef.current?.focus() }), [perform, openJob, ownVersions]);

  function onUndo() {
    const back = undoRef.current;
    if (!back) return;
    undoRef.current = null;
    const subject = undoSubjectRef.current;
    headingRef.current?.focus();
    setToast(null);
    startTransition(async () => {
      let result: ActionResult;
      try {
        result = await back();
      } catch {
        result = { ok: false, code: "failed" };
      }
      if (result.ok) {
        noteVersion(undoJobRef.current ?? undefined, result);
        recordSignal("undo_used", "customers", "customer.undo");
        showToast("Undone.", false, subject);
      } else {
        const failure = undoFailure(result.code === "failed" && (await sessionEnded()) ? "signed_out" : result.code, undoRefusedRef.current);
        recordSignal(failure.retry ? "save_failed" : "undo_refused", "customers", "customer.undo");
        undoRef.current = failure.retry ? back : null;
        showToast(failure.message, failure.retry, null, undefined, "failure");
      }
    });
  }

  function dismissToast() {
    if (toastWrapRef.current?.contains(document.activeElement)) headingRef.current?.focus();
    setToast(null);
  }

  function onSelect(e: React.MouseEvent<HTMLAnchorElement>, row: RowVM) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const desktop = window.matchMedia("(min-width: 1024px)").matches;
    focusPane.current = !desktop;
    picked.current = true;
    startTransition(() => {
      setOptimisticSelected(row.id);
      router.push(row.href, { scroll: !desktop });
    });
  }

  // The toast names the customer it is about once a different customer is open.
  const toastText =
    toast && toast.customer && toast.customer.id !== optimisticSelected ? `${toast.named} for ${toast.customer.label}.` : toast?.message;
  const hasDetail = selectedId !== null;
  const matchCount = rows.length;
  const noCustomersAtAll = rows.length === 0 && !searching && filter === "all";

  return (
    <CustomerActionsProvider value={actions}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="text-2xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Customers
            </h1>
            <p className="text-sm text-muted-foreground">
              <span className="tabular">{needsCount}</span> {needsCount === 1 ? "needs" : "need"} you today
            </p>
          </div>
          <AddCustomer />
        </div>

        <div className={cn("flex-col gap-3", explicit ? "hidden lg:flex" : "flex")}>
          <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
            <nav aria-label="Show customers" className="inline-flex w-fit max-w-full rounded-lg border bg-card p-1">
              {(
                [
                  { f: "needs", label: "Needs you today" },
                  { f: "all", label: "All" },
                ] as const
              ).map((c) => {
                const active = !searching && filter === c.f;
                return (
                  <Link
                    key={c.f}
                    href={customersHref({ filter: c.f })}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "inline-flex min-h-11 items-center gap-2 rounded-md px-4 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                      active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {c.label}
                    {c.f === "needs" && <span className="tabular">{needsCount}</span>}
                  </Link>
                );
              })}
            </nav>

            <form role="search" action="/customers" method="get" className="flex min-w-0 items-end gap-2">
              {filter !== "needs" && <input type="hidden" name="filter" value={filter} />}
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <label htmlFor="customers-q" className="text-sm font-medium">Name or number</label>
                <Input key={q} id="customers-q" name="q" defaultValue={q} maxLength={60} placeholder="e.g. Sam or 555 0100" className="h-11 xl:w-64" />
              </div>
              <Button type="submit" variant="outline" className="min-h-11">Search</Button>
              {canExport && (
                <ExportDialog
                  kind="customers"
                  href={`/api/exports/customers?${new URLSearchParams({ filter, ...(q ? { q } : {}) })}`}
                  viewLabel={searching ? `matching "${q.trim()}"` : filter === "needs" ? "Needs you today" : "All"}
                  zoneLabel={zoneLabel}
                />
              )}
            </form>
          </div>

          {searching && matchCount > 0 && (
            <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
              <span>
                {searchSummary(matchCount, truncated, q)}
              </span>
              <Link href={customersHref({ filter })} className={link}>Clear search</Link>
            </p>
          )}
        </div>

        <div className={cn("grid gap-6", hasDetail && "lg:grid-cols-[20rem_minmax(0,1fr)]")}>
          <section aria-label="Customers" className={cn("min-w-0", explicit && "hidden lg:block")}>
            {rows.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed bg-card px-6 py-12 text-center">
                {searching ? (
                  <>
                    <p className="font-medium">No customers match.</p>
                    <Link href={customersHref({ filter })} className={link}>Clear search</Link>
                  </>
                ) : noCustomersAtAll ? (
                  <p className="font-medium">No customers yet. They appear here after their first call.</p>
                ) : filter === "needs" ? (
                  <>
                    <p className="font-medium">Nobody needs you today.</p>
                    <Link href={customersHref({ filter: "all" })} className={link}>See all customers</Link>
                  </>
                ) : (
                  <p className="font-medium">No customers yet. They appear here after their first call.</p>
                )}
              </div>
            ) : (
              <ul ref={listRef} className="flex flex-col" aria-label="Customers">
                {rows.map((row) => (
                  <CustomerRow key={row.id} row={row} today={today} selected={row.id === optimisticSelected} onSelect={onSelect} />
                ))}
              </ul>
            )}
            {truncated && !searching && (
              <p className="pt-2 text-sm text-muted-foreground">Showing the 50 with the newest activity. Search to find anyone else.</p>
            )}
          </section>

          {hasDetail && (
            <section className={cn("min-w-0 flex-col gap-2 lg:sticky lg:top-20 lg:self-start", explicit ? "flex" : "hidden lg:flex")}>
              <Link
                href={customersHref({ filter, q })}
                onClick={() => {
                  // Return focus to the row that was open once the list is back on screen.
                  restoreRow.current = selectedId;
                }}
                className="inline-flex min-h-11 w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:hidden"
              >
                <ArrowLeft className="size-4" aria-hidden="true" /> Back to customers
              </Link>
              <div
                ref={paneRef}
                tabIndex={0}
                role="region"
                aria-label="Customer details"
                aria-busy={optimisticSelected !== selectedId}
                className="min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:max-h-[calc(100svh-6.5rem)] lg:overflow-y-auto"
              >
                {children}
              </div>
            </section>
          )}
        </div>
      </div>

      <div ref={toastWrapRef} role="status" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6">
        {toast && <QueueToast key={toast.key} toast={{ key: toast.key, message: toastText ?? toast.message, undo: toast.undo, kind: toast.kind }} onUndo={onUndo} onDismiss={dismissToast} />}
      </div>
    </CustomerActionsProvider>
  );
}
