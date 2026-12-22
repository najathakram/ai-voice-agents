"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { retryDelivery } from "@/modules/notifications/actions";
import {
  TOO_OLD_TO_TRY_AGAIN,
  TRY_AGAIN_SMS_WARNING,
  canTryAgain,
  deliveryTroubleText,
  failureText,
  callTextLine,
  notificationLine,
  relativeTime,
  tooOldToTryAgain,
} from "@/modules/notifications/present";
import type { TroubleRow } from "@/modules/notifications/queries";
import Link from "next/link";
import { CallBackLink } from "./call-back-link";
import type { Notice } from "./use-notice";

function title(row: TroubleRow): string {
  if (row.source === "customer") return "Text to a customer";
  return row.kind ? notificationLine(row.kind, row.reason, 1, row.callReason) : "An alert";
}

/**
 * "Could not deliver": the person's own alerts that did not arrive and the texts to customers that did not go.
 * Try again is for the person's own alerts only, and a text carries the warning that it may send a second one.
 * A customer text never offers Try again: whether it went out is unknown until a person calls.
 */
export function CouldNotDeliver({
  rows,
  timeZone,
  nowIso,
  notify,
  onChanged,
}: {
  rows: TroubleRow[];
  timeZone: string;
  nowIso: string;
  notify: Notice;
  onChanged: () => void;
}) {
  const tenantId = useTenantStamp();
  const [busy, setBusy] = useState<string | null>(null);
  // Rows the database refused as too old, oldest first: a page left open past the limit still offered the button.
  const [refused, setRefused] = useState<readonly string[]>([]);
  // The button the person pressed is gone, so focus goes to the line that took its place.
  useEffect(() => {
    const last = refused[refused.length - 1];
    if (last) document.getElementById(`too-old-${last}`)?.focus();
  }, [refused]);
  const now = new Date(nowIso);

  async function again(id: string) {
    setBusy(id);
    try {
      const r = await retryDelivery({ tenantId, deliveryId: id });
      if (r.ok) {
        notify("We will try again.");
        onChanged();
      } else {
        if (r.code === "too_old") setRefused((s) => [...s, id]);
        notify(failureText(r.code), { failure: true });
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="could-not-deliver" className="flex flex-col gap-2 rounded-lg border bg-warning-soft p-4" data-testid="could-not-deliver">
      <h2 id="could-not-deliver" className="text-base font-semibold text-warning">
        Could not deliver
      </h2>
      <ul className="flex flex-col divide-y divide-warning/20">
        {rows.map((r) => {
          const line = r.source === "customer" ? callTextLine(r.status, r.skipReason).text : deliveryTroubleText(r.channel, r.status, r.skipReason);
          const eligible = r.source === "mine" && canTryAgain({ status: r.status, kind: "alert" });
          // An email is held to its alert's age, a text to its own (see tooOldToTryAgain): past it nothing would be sent.
          const tooOld = eligible && (refused.includes(r.id) || tooOldToTryAgain(r.channel, r.channel === "email" ? r.alertCreatedAt : r.createdAt, now));
          const retry = eligible && !tooOld;
          return (
            <li key={`${r.source}-${r.id}`} className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium break-words">{title(r)}</p>
                <p className="text-sm break-words text-foreground">{line}</p>
                <p className="text-xs text-muted-foreground">{relativeTime(r.createdAt, now, timeZone)}</p>
                {r.source === "customer" && r.callId && (
                  <Link href={`/calls/${r.callId}`} className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                    Open the call
                  </Link>
                )}
                {r.source === "customer" && r.phoneE164 && <CallBackLink phone={r.phoneE164} />}
                {tooOld && (
                  <p id={`too-old-${r.id}`} tabIndex={-1} className="text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                    {TOO_OLD_TO_TRY_AGAIN}
                  </p>
                )}
                {retry && r.channel === "sms" && <p className="text-xs text-warning">{TRY_AGAIN_SMS_WARNING}</p>}
              </div>
              {retry && (
                <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} aria-busy={busy === r.id} onClick={() => void again(r.id)}>
                  Try again
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
