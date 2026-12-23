"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { BellOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { dismissNotification, markAllRead, markRead, restoreNotification } from "@/modules/notifications/actions";
import { failureText, groupByDay, notificationLine, relativeTime, showsCallBack, subjectHref } from "@/modules/notifications/present";
import type { NotificationItem, TroubleRow } from "@/modules/notifications/queries";
import { CallBackLink } from "./call-back-link";
import { CouldNotDeliver } from "./could-not-deliver";
import { announceAlertsChanged } from "./use-bell";
import { useNotice } from "./use-notice";

export type AlertFilter = "all" | "unread";

const FILTERS: readonly { value: AlertFilter; label: string; href: string }[] = [
  { value: "all", label: "All", href: "/notifications" },
  { value: "unread", label: "Unread", href: "/notifications?filter=unread" },
];

/**
 * The Alerts page. All or Unread (the choice is in the URL, L-024), grouped by day, each row opens what it is about,
 * Dismiss has an Undo, and owners and managers also see the alerts that did not reach them. One status region (L-015).
 */
export function NotificationsScreen({
  items,
  truncated,
  trouble,
  filter,
  timeZone,
  nowIso,
}: {
  items: NotificationItem[];
  truncated: boolean;
  /** Null for staff: the section is for owners and managers. */
  trouble: TroubleRow[] | null;
  filter: AlertFilter;
  timeZone: string;
  nowIso: string;
}) {
  const router = useRouter();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [readNow, setReadNow] = useState<ReadonlySet<string>>(new Set());
  const [, startTransition] = useTransition();
  const { notify, region } = useNotice();
  const tenantId = useTenantStamp();
  const now = new Date(nowIso);

  // L-022: an optimistic change hides what the server copy still shows.
  const shown = items.filter((i) => !hidden.has(i.id));
  const unread = shown.filter((i) => !i.read && !readNow.has(i.id)).length;
  const groups = groupByDay(shown, now, timeZone);

  const refresh = () => {
    announceAlertsChanged();
    startTransition(() => router.refresh());
  };
  const focusHeading = () => document.querySelector<HTMLElement>("[data-alerts-heading]")?.focus();

  async function dismiss(id: string) {
    setHidden((h) => new Set(h).add(id));
    focusHeading();
    const r = await dismissNotification({ tenantId, id }).catch(() => ({ ok: false as const, code: "failed" as const }));
    if (!r.ok) {
      setHidden((h) => {
        const next = new Set(h);
        next.delete(id);
        return next;
      });
      notify(failureText(r.code), { failure: true });
      return;
    }
    notify("Alert dismissed.", {
      undo: async () => {
        const back = await restoreNotification({ tenantId, id });
        if (back.ok) {
          setHidden((h) => {
            const next = new Set(h);
            next.delete(id);
            return next;
          });
          refresh();
        }
        return back.ok;
      },
    });
    refresh();
  }

  async function readAll() {
    // Only what this tap marks is taken back on failure: an alert opened and saved before stays read.
    const marked = shown.filter((i) => !i.read && !readNow.has(i.id)).map((i) => i.id);
    setReadNow((s) => new Set([...s, ...marked]));
    const r = await markAllRead({ tenantId }).catch(() => ({ ok: false as const, code: "failed" as const }));
    if (r.ok) {
      notify("All alerts marked as read.");
      // Only after a save: a refresh while offline would replace the screen, and the message with it.
      refresh();
    } else {
      setReadNow((s) => new Set([...s].filter((x) => !marked.includes(x))));
      notify(failureText(r.code), { failure: true });
    }
  }

  async function opened(id: string, wasRead: boolean) {
    if (wasRead) return;
    setReadNow((s) => new Set(s).add(id));
    const r = await markRead({ tenantId, ids: [id] }).catch(() => ({ ok: false as const, code: "failed" as const }));
    if (r.ok) return announceAlertsChanged();
    setReadNow((s) => new Set([...s].filter((x) => x !== id)));
    notify(failureText(r.code), { failure: true });
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Filter alerts" className="flex gap-2">
          {FILTERS.map((f) => (
            <Link
              key={f.value}
              href={f.href}
              aria-current={f.value === filter ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                f.value === filter ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {f.label}
            </Link>
          ))}
        </nav>
        {unread > 0 ? (
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void readAll()}>
            Mark all as read
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing unread</p>
        )}
      </div>

      {trouble && trouble.length > 0 && <CouldNotDeliver rows={trouble} timeZone={timeZone} nowIso={nowIso} notify={notify} onChanged={refresh} />}

      {shown.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed bg-card px-6 py-14 text-center">
          <BellOff className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium">{filter === "unread" ? "You are all caught up" : "No alerts yet"}</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            {filter === "unread"
              ? "Nothing is waiting for you. Show all alerts to see older ones."
              : "When a caller needs you, a visit is booked or something needs a look, it shows up here."}
          </p>
          {filter === "unread" && (
            <Button asChild variant="link" className="min-h-11">
              <Link href="/notifications">Show all alerts</Link>
            </Button>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {groups.map((g) => (
            <section key={g.label} aria-label={g.label} className="flex flex-col gap-2">
              <h2 className="text-sm font-semibold text-muted-foreground">{g.label}</h2>
              <ul className="overflow-hidden rounded-lg border bg-card">
                {g.items.map((n) => {
                  const isRead = n.read || readNow.has(n.id);
                  return (
                    <li key={n.id} data-testid="alert-row" className="flex min-w-0 flex-wrap items-center gap-x-1 border-b last:border-b-0">
                      <Link
                        href={subjectHref(n.subjectType, n.subjectId, { contactId: n.contactId, visitAt: n.visitAt, timeZone: timeZone }) ?? "/notifications"}
                        onClick={() => void opened(n.id, isRead)}
                        className="flex min-h-14 min-w-0 flex-1 basis-0 items-start gap-3 px-4 py-3 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      >
                        <span aria-hidden="true" className={cn("mt-1.5 size-2 shrink-0 rounded-full", isRead ? "bg-transparent" : n.urgent ? "bg-urgent" : "bg-primary")} />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className={cn("text-sm break-words", !isRead && "font-semibold")}>
                            {!isRead && <span className="sr-only">Unread: </span>}
                            {notificationLine(n.kind, n.reason, n.occurrences, n.callReason)}
                          </span>
                          <span className="text-xs text-muted-foreground">{relativeTime(n.createdAt, now, timeZone)}</span>
                        </span>
                      </Link>
                      <Button
                        type="button"
                        variant="ghost"
                        className="size-11 shrink-0"
                        aria-label={`Dismiss: ${notificationLine(n.kind, n.reason, n.occurrences, n.callReason)}`}
                        onClick={() => void dismiss(n.id)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                      {showsCallBack(n.kind, n.phoneE164) && <CallBackLink phone={n.phoneE164} className="basis-full pb-1 pl-9" />}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {truncated && <p className="text-sm text-muted-foreground">Showing the latest 100 alerts. Dismiss some to see older ones.</p>}
        </div>
      )}
      {region}
    </div>
  );
}
