"use client";

import Link from "next/link";
import type { NeedReason } from "@/modules/calls/triage";
import { useTodayActions } from "./today-queue";

export interface OtherCall {
  id: string;
  /** Formatted on the server in the business time zone. */
  time: string;
  /** What this call needs, in words. */
  note: string;
  /** The same need, as a code, so the pane can show the caller's most urgent one. */
  reason: NeedReason;
  /** Clock time only ("8:18 PM"), formatted on the server in the business time zone. */
  clock: string;
  href: string;
}

/** The caller's other open calls, each a link to that call. Inside Today a click shows it without a page flash. */
export function OtherCalls({ calls }: { calls: OtherCall[] }) {
  const today = useTodayActions();
  if (calls.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm font-medium">Other open calls from this caller</p>
      <ul className="flex flex-col" aria-label="Other open calls from this caller">
        {calls.map((c) => (
          <li key={c.id}>
            <Link
              href={c.href}
              prefetch={false}
              scroll={false}
              onClick={(e) => {
                if (!today || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                today.open(c.id, c.href);
              }}
              className="inline-flex min-h-11 items-center gap-2 text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <span className="tabular">{c.time}</span>
              <span>{c.note}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
