"use client";

import Link from "next/link";
import { useState } from "react";
import { Bell } from "lucide-react";
import { Popover } from "radix-ui";
import { Button } from "@/components/ui/button";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { markAllRead, markRead } from "@/modules/notifications/actions";
import {
  BELL_LIST_SIZE,
  bellAnnouncement,
  bellButtonName,
  bellCountLabel,
  failureText,
  notificationLine,
  relativeTime,
  showsCallBack,
  subjectHref,
} from "@/modules/notifications/present";
import { CallBackLink } from "./call-back-link";
import { announceAlertsChanged, useBell } from "./use-bell";

function CountBadge({ unread, className }: { unread: number; className?: string }) {
  const label = bellCountLabel(unread);
  if (!label) return null;
  return (
    <span
      aria-hidden="true"
      data-testid="bell-count"
      className={cn(
        "tabular inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs leading-5 font-semibold text-primary-foreground",
        className,
      )}
    >
      {label}
    </span>
  );
}

/**
 * The announcement for screen readers. The wrapper is ALWAYS mounted (L-015) and only its text changes, politely.
 * It is a live region but not role="status": each screen owns exactly one status region (its undo toast), and a second
 * one would make every `getByRole("status")` ambiguous.
 * Nothing is spoken until the first answer arrives, so a page load does not read out the count.
 */
function BellStatus({ loaded, unread }: { loaded: boolean; unread: number }) {
  return (
    <span aria-live="polite" aria-atomic="true" className="sr-only" data-testid="bell-status">
      {loaded ? bellAnnouncement(unread) : ""}
    </span>
  );
}

/**
 * The bell in the desktop sidebar: an unread count (1 to 9, then "9+") and a popover of the latest ten.
 * Refreshes on focus and every minute. Rows open the thing they are about and mark themselves read.
 */
export function NotificationBell() {
  const bell = useBell();
  const [open, setOpen] = useState(false);
  // What a save that did not happen says, in the popover (the next time it is open, for a row that closed it).
  const [failure, setFailure] = useState<string | null>(null);
  const now = new Date();

  async function openRow(id: string, wasRead: boolean) {
    setOpen(false);
    if (wasRead) return;
    setFailure(null);
    bell.patch((s) => ({ ...s, unread: Math.max(0, s.unread - 1), items: s.items.map((i) => (i.id === id ? { ...i, read: true } : i)) }));
    const r = await markRead({ tenantId: bell.tenantId, ids: [id] }).catch(() => ({ ok: false as const, code: "failed" as const }));
    if (!r.ok) unmark([id], r.code);
    announceAlertsChanged();
  }

  async function readAll() {
    const count = bell.unread;
    const ids = bell.items.filter((i) => !i.read).map((i) => i.id);
    setFailure(null);
    bell.patch((s) => ({ ...s, unread: 0, items: s.items.map((i) => ({ ...i, read: true })) }));
    const r = await markAllRead({ tenantId: bell.tenantId }).catch(() => ({ ok: false as const, code: "failed" as const }));
    if (!r.ok) unmark(ids, r.code, count);
    announceAlertsChanged();
  }

  /** The save did not happen: those alerts are unread again (a refresh that cannot reach the server keeps what is shown). */
  function unmark(ids: string[], code: string, count = ids.length) {
    bell.patch((s) => ({ ...s, unread: s.unread + count, items: s.items.map((i) => (ids.includes(i.id) ? { ...i, read: false } : i)) }));
    setFailure(failureText(code));
  }

  return (
    <SidebarMenuItem>
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) void bell.refresh();
          else setFailure(null);
        }}
      >
        <Popover.Trigger asChild>
          <SidebarMenuButton tooltip="Alerts" aria-label={bellButtonName(bell.unread)} data-testid="bell" className="relative">
            <Bell aria-hidden="true" />
            {bell.unread > 0 && (
              <span aria-hidden="true" data-testid="bell-dot" className="absolute top-1 right-1 hidden size-2 rounded-full bg-primary group-data-[collapsible=icon]:block" />
            )}
            <span>Alerts</span>
            <CountBadge unread={bell.unread} className="ml-auto group-data-[collapsible=icon]:hidden" />
          </SidebarMenuButton>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="right"
            align="start"
            sideOffset={8}
            collisionPadding={8}
            aria-label="Alerts"
            data-testid="bell-popover"
            className="z-50 w-[min(24rem,calc(100vw-1rem))] rounded-lg border bg-popover text-popover-foreground shadow-md outline-none"
          >
            <div className="flex items-center justify-between gap-3 border-b px-4 py-2">
              <h2 className="text-sm font-semibold">Alerts</h2>
              {bell.unread > 0 ? (
                <Button type="button" variant="ghost" className="min-h-11 text-primary" onClick={() => void readAll()}>
                  Mark all as read
                </Button>
              ) : (
                <span className="text-sm text-muted-foreground">Nothing new</span>
              )}
            </div>
            {failure && (
              <p role="alert" className="border-b px-4 py-2 text-sm text-destructive">
                {failure}
              </p>
            )}
            {bell.items.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                {bell.loaded ? "No alerts yet. New ones show up here." : "Loading alerts"}
              </p>
            ) : (
              <ul aria-label="Latest alerts" className="max-h-96 overflow-y-auto">
                {bell.items.slice(0, BELL_LIST_SIZE).map((n) => (
                  <li key={n.id} className="border-b last:border-b-0">
                    <Link
                      href={subjectHref(n.subjectType, n.subjectId, { contactId: n.contactId, visitAt: n.visitAt, timeZone: bell.timeZone }) ?? "/notifications"}
                      onClick={() => void openRow(n.id, n.read)}
                      className="flex min-h-11 min-w-0 items-start gap-3 px-4 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      <span
                        aria-hidden="true"
                        className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read ? "bg-transparent" : n.urgent ? "bg-urgent" : "bg-primary")}
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className={cn("text-sm break-words", !n.read && "font-semibold")}>
                          {!n.read && <span className="sr-only">Unread: </span>}
                          {notificationLine(n.kind, n.reason, n.occurrences, n.callReason)}
                        </span>
                        <span className="text-xs text-muted-foreground">{relativeTime(n.createdAt, now, bell.timeZone)}</span>
                      </span>
                    </Link>
                    {showsCallBack(n.kind, n.phoneE164) && <CallBackLink phone={n.phoneE164} className="pb-1 pl-9" />}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-x-2 border-t px-2 py-1">
              <Link
                href="/notifications"
                onClick={() => setOpen(false)}
                className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                See all alerts
              </Link>
              <Link
                href="/settings/notifications"
                onClick={() => setOpen(false)}
                className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                Alert settings
              </Link>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <BellStatus loaded={bell.loaded} unread={bell.unread} />
    </SidebarMenuItem>
  );
}

/**
 * The phone's version: a tab in the bottom bar that opens the Alerts page. A popover over a bottom bar is awkward
 * with a thumb, and the page has everything the popover has. Same count, same refresh.
 */
export function BellNavItem({ active }: { active: boolean }) {
  const bell = useBell();
  return (
    <li>
      <Link
        href="/notifications"
        aria-current={active ? "page" : undefined}
        aria-label={bellButtonName(bell.unread)}
        data-testid="bell-mobile"
        className={cn(
          "relative flex min-h-14 flex-col items-center justify-center gap-1 text-xs font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          active ? "text-primary" : "text-muted-foreground",
        )}
      >
        <span className="relative">
          <Bell className="size-5" aria-hidden="true" />
          <CountBadge unread={bell.unread} className="absolute -top-2 left-3 min-w-4 px-1 text-[0.625rem] leading-4" />
        </span>
        <span aria-hidden="true">Alerts</span>
      </Link>
      <BellStatus loaded={bell.loaded} unread={bell.unread} />
    </li>
  );
}
