"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { useRef, useState } from "react";
import { appointmentsHref } from "@/components/appointments/model";
import { dayOf } from "@/components/appointments/range";
import { cardWords, whenLabel } from "@/components/appointments/words";
import { Button } from "@/components/ui/button";
import { checkGoogleNow, disconnectGoogle } from "@/modules/scheduling/connect-actions";
import type { CalendarLeftover, ConnectionRow, StaffRow } from "@/modules/scheduling/types";
import { ConfirmDialog } from "./confirm-dialog";
import { focusReturn } from "./fields";
import { GOOGLE_TOASTS, disconnectDescription, googleActionFailure, googleRowModel } from "./google-model";
import type { ToastHost } from "./toast-host";

/**
 * One person's Google Calendar row on the Scheduling screen (S6 B8): the state in plain words and only the buttons that
 * work for this person's role. Connect and Reconnect are a plain form post to the start route (owner only); Check now and
 * Disconnect are server actions. The leftovers are the visits P26 says need a look, in P26's own words.
 */
export function GoogleRow({
  person,
  connection,
  configured,
  isOwner,
  missingVisits,
  sharedWith,
  accountSharedWith,
  leftovers,
  nowIso,
  timeZone,
  show,
}: {
  person: StaffRow;
  connection: ConnectionRow | null;
  configured: boolean;
  isOwner: boolean;
  missingVisits: number;
  sharedWith: readonly string[];
  /** Other people with a live connection on this person's Google account: Disconnect leaves them connected, and says so. */
  accountSharedWith: readonly string[];
  leftovers: readonly CalendarLeftover[];
  /** The server's clock at render time: "Checked 2 minutes ago" is measured from it, so the page reads the same on every device. */
  nowIso: string;
  timeZone: string;
  show: ToastHost["show"];
}) {
  const tenantId = useTenantStamp();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"check" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const returnKey = useRef(`google-${person.id}-disconnect`);
  const rowRef = useRef<HTMLDivElement>(null);

  const view = googleRowModel({ configured, isOwner, personName: person.name, connection, missingVisits, sharedWith, now: new Date(nowIso) });
  const cards = leftovers
    .map((l) => ({ l, words: cardWords(l, timeZone) }))
    .filter((c) => c.words.text !== "");

  async function checkNow() {
    if (busy) return;
    setBusy("check");
    try {
      const r = await checkGoogleNow({ tenantId, staffId: person.id });
      if (r.ok) show(r.waiting ? GOOGLE_TOASTS.checkWaiting(person.name) : GOOGLE_TOASTS.checkAsked(person.name));
      else show(googleActionFailure(r.code), { failure: true });
    } catch {
      show(GOOGLE_TOASTS.failed, { failure: true });
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    if (busy) return;
    setBusy("disconnect");
    setError(null);
    try {
      const r = await disconnectGoogle({ tenantId, staffId: person.id });
      if (r.ok) {
        setConfirming(false);
        show(GOOGLE_TOASTS.disconnected(person.name));
      } else setError(googleActionFailure(r.code));
    } catch {
      setError(GOOGLE_TOASTS.failed);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div ref={rowRef} tabIndex={-1} className="flex flex-col gap-2 outline-none" data-testid={`google-${person.id}`}>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">Google Calendar</p>
        <p className="text-sm text-muted-foreground break-words" data-testid="google-text">
          {view.text}
        </p>
        {view.hint && <p className="text-sm text-muted-foreground">{view.hint}</p>}
        {view.note && <p className="text-sm text-muted-foreground">{view.note}</p>}
      </div>

      {(view.connect || view.check || view.disconnect) && (
        <div className="flex flex-wrap items-center gap-2">
          {view.connect && (
            <form method="post" action="/api/integrations/google/start">
              <input type="hidden" name="tenantId" value={tenantId} />
              <input type="hidden" name="staffId" value={person.id} />
              <Button type="submit" variant={view.kind === "withdrawn" ? "default" : "outline"} className="min-h-11" data-return={`google-${person.id}-connect`}>
                {view.connect}
                <span className="sr-only"> Google Calendar for {person.name}</span>
              </Button>
            </form>
          )}
          {view.check && (
            <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} data-return={`google-${person.id}-check`} onClick={() => void checkNow()}>
              {busy === "check" ? "Checking" : "Check now"}
              <span className="sr-only"> {person.name}&apos;s Google Calendar</span>
            </Button>
          )}
          {view.disconnect && (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={busy !== null}
              data-return={`google-${person.id}-disconnect`}
              onClick={() => {
                setError(null);
                setConfirming(true);
              }}
            >
              Disconnect<span className="sr-only"> {person.name}&apos;s Google Calendar</span>
            </Button>
          )}
        </div>
      )}

      {cards.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md border bg-background p-3" aria-label={`Visits that need a look for ${person.name}`} data-testid="google-leftovers">
          {cards.map(({ l, words }) => (
            <li key={l.appointmentId} className="text-sm">
              <Link className="font-medium underline underline-offset-2" href={appointmentsHref({ view: "week", date: dayOf(l.startsAt, timeZone), visitId: l.appointmentId })}>
                {whenLabel(l.startsAt, timeZone)}
              </Link>
              <span className="text-muted-foreground">: {words.text}</span>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={confirming}
        title={`Disconnect ${person.name}'s Google Calendar?`}
        description={disconnectDescription(person.name, accountSharedWith)}
        confirmLabel="Disconnect"
        cancelLabel="Keep connected"
        busy={busy === "disconnect"}
        error={error}
        onConfirm={() => void disconnect()}
        onClose={() => setConfirming(false)}
        // Disconnect disappears once it has worked: focus then goes to this person's row, never to the page body (L-018).
        returnFocus={() => (document.querySelector(`[data-return="${returnKey.current}"]`) ? focusReturn(returnKey.current)() : rowRef.current?.focus())}
      />
    </div>
  );
}
