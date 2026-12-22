"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { noSummaryLabel } from "@/components/calls/consent";
import { DetailsBadge, DispositionBadge, StatusBadge } from "@/components/calls/status-badges";
import { cn } from "@/lib/utils";
import { type FeedbackReason, feedbackNeedLine } from "@/modules/calls/feedback";
import { NEED_REASON_LABEL, type NeedReason } from "@/modules/calls/triage";
import type { CallDisposition, CallStatus, FollowUpStatus } from "@/modules/calls/types";

/** Everything a card shows, already formatted on the server (no Intl or Date on the client). */
export interface QueueItem {
  /** The newest call of this caller: the card links to it and DOM ids use it. */
  id: string;
  /** Every call the card stands for, newest first (the ids the page rendered). */
  ids: string[];
  /** The calls Done acts on: the ones that need a person, with the status each had when the page rendered. */
  open: { id: string; followUpStatus: FollowUpStatus }[];
  /** `tel:` link for the number to ring: the one the caller asked for, else the caller's. Null when there is neither. */
  telHref: string | null;
  /** The caller's call-back request: another number to ring (null when it is their own) and the best time they gave. */
  callBack?: { number: string | null; bestTime: string | null; withheld: boolean } | null;
  /** The linked customer's name, or null: the number then heads the card. */
  name: string | null;
  number: string;
  time: string;
  reason: NeedReason | null;
  summary: string | null;
  refused?: boolean;
  /** Calls from this caller on the card (1 for a single call). */
  callCount: number;
  status: CallStatus;
  disposition: CallDisposition;
  followUpStatus: FollowUpStatus;
  /** The newest call has no full details yet and is over an hour old ("Details still coming"). */
  detailsPending?: boolean;
  /** Someone in the business said this call went wrong (shown as the need line). */
  feedbackReason?: FeedbackReason | null;
}

export function queueLinkId(id: string): string {
  return `queue-link-${id}`;
}

export function QueueCard({
  item,
  href,
  selected,
  leaving,
  onSelect,
  onDone,
}: {
  item: QueueItem;
  href: string;
  selected: boolean;
  leaving: boolean;
  onSelect: (e: React.MouseEvent<HTMLAnchorElement>, item: QueueItem, href: string) => void;
  onDone: (item: QueueItem) => void;
}) {
  return (
    <li
      data-queue-card={item.id}
      className="relative"
      inert={leaving}
      aria-hidden={leaving ? true : undefined}
    >
      <div className="pb-2">
        <div
          className={cn(
            "relative flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4 shadow-card transition-transform duration-100 active:scale-[0.98] motion-reduce:transform-none",
            selected ? "lg:border-primary lg:bg-accent" : "hover:bg-muted/40",
          )}
        >
          <div className="flex min-w-0 items-baseline justify-between gap-3">
            <Link
              id={queueLinkId(item.id)}
              href={href}
              prefetch={false}
              scroll={false}
              aria-current={selected ? "true" : undefined}
              onClick={(e) => onSelect(e, item, href)}
              className="inline-flex min-h-11 min-w-0 items-center truncate text-headline after:absolute after:inset-0 after:rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <span className="truncate">{item.name ?? item.number}</span>
            </Link>
            <span className="tabular shrink-0 text-meta whitespace-nowrap text-muted-foreground">
              {item.callCount > 1 && <span className="mr-2 font-medium text-foreground">{item.callCount} calls</span>}
              {item.time}
            </span>
          </div>
          {item.callBack?.number && (
            <p className="min-w-0 text-sm">
              <span className="text-muted-foreground">Call back on </span>
              <span className="tabular font-semibold">{item.callBack.number}</span>
            </p>
          )}
          {item.name && (
            <p className="tabular -mt-1 truncate text-sm text-muted-foreground">
              {item.callBack?.number && !item.callBack.withheld && "Called from "}
              {item.number}
            </p>
          )}
          {item.callBack?.bestTime && (
            <p className="min-w-0 text-sm break-words">
              <span className="text-muted-foreground">Best time </span>
              {item.callBack.bestTime}
            </p>
          )}
          {item.reason && (
            <p className={cn("flex min-w-0 items-center gap-1.5 text-sm font-medium", item.reason === "urgent" ? "text-urgent" : "text-warning")}>
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current" />
              <span className="min-w-0">
                {item.reason === "flagged" && item.feedbackReason ? feedbackNeedLine(item.feedbackReason) : NEED_REASON_LABEL[item.reason]}
              </span>
            </p>
          )}
          <p className="line-clamp-2 min-w-0 text-sm break-words text-muted-foreground">{item.summary ?? noSummaryLabel(item.refused)}</p>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap gap-1.5">
              {!item.reason && <DispositionBadge value={item.disposition} />}
              {item.reason !== "failed" && <StatusBadge value={item.status} />}
              <DetailsBadge pending={item.detailsPending === true} />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {item.telHref && (
                <Button asChild variant="tinted" className="relative z-10 min-h-11">
                  <a href={item.telHref} aria-label={`Call ${item.callBack?.number ?? item.number}`}>Call</a>
                </Button>
              )}
              {item.reason && (
                <Button
                  type="button"
                  variant="secondary"
                  className="relative z-10 min-h-11"
                  aria-label={`Mark call from ${item.number} done`}
                  onClick={() => onDone(item)}
                >
                  Done
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}
