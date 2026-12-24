import { consentLabel } from "./consent";
import { CallTextStatus } from "@/components/notifications/call-text-status";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CallActions } from "@/components/calls/call-actions";
import { CallFeedback } from "@/components/calls/call-feedback";
import { OtherCalls, type OtherCall } from "@/components/today/other-calls";
import { DispositionBadge, FollowUpBadge, StatusBadge, UrgentBadge } from "@/components/calls/status-badges";
import { formatDateTime, formatPhone, offsetLabel, timeAndDuration } from "@/lib/format";
import type { CallDetail } from "@/modules/calls/queries";
import type { CallFeedbackView } from "@/modules/calls/feedback-queries";
import { RecordingPlayer } from "@/components/calls/recording-player";
import { recordingPanel } from "@/modules/calls/recording";
import { cn } from "@/lib/utils";
import { feedbackNeedLine } from "@/modules/calls/feedback";
import { paneReason, shownCallback } from "@/modules/calls/group";
import { NEED_REASON_LABEL, needReason } from "@/modules/calls/triage";

function Recording({ call }: { call: CallDetail }) {
  const panel = recordingPanel({ consentState: call.consentState, recordingState: call.recordingState, hasUrl: Boolean(call.audioUrl) });
  if (panel.kind === "message") return <p className="text-sm text-muted-foreground">{panel.text}</p>;
  return (
    <RecordingPlayer
      callId={call.id}
      initialUrl={panel.kind === "player" ? call.audioUrl : null}
      unavailableText={panel.kind === "unavailable" ? panel.text : ""}
    />
  );
}

/**
 * Everything about one call below the page's back link. Rendered on /calls/[id] (h1) and inside the
 * Today detail pane (h2, stacked, with an "Open full page" link).
 */
export function CallDetailView({
  call,
  timeZone,
  headingLevel,
  inToday = false,
  feedback = { mine: null, latest: null },
  others = [],
}: {
  call: CallDetail;
  timeZone: string;
  headingLevel: "h1" | "h2";
  inToday?: boolean;
  feedback?: CallFeedbackView;
  /** The caller's other open calls (Today only). */
  others?: OtherCall[];
}) {
  const Heading = headingLevel;
  const refused = call.consentState === "refused";
  const sectionLevel = headingLevel === "h1" ? "h2" : "h3";
  const reason = needReason(call);
  // The pane shows the newest call but gives the caller's most urgent reason, the same one the card shows (T1).
  const why = paneReason(reason, others);
  const number = formatPhone(call.callerE164, call.callerWithheld);
  const asked = shownCallback(call.callback, call.callerE164);
  // Same as Calls and Today: the customer's name leads, the number comes second; with no name the number leads.
  const name = call.customer?.name?.trim() || null;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <Heading tabIndex={-1} data-call-heading className="text-2xl font-semibold tracking-tight break-words outline-none">{name ?? number}</Heading>
            <p className="tabular text-sm text-muted-foreground">
              {name && `${number} · `}
              {timeAndDuration(formatDateTime(call.startedAt ?? call.sortAt, timeZone), call.durationSeconds)}
            </p>
            {call.customer && (
              <p className="text-sm">
                {!name && <span className="text-muted-foreground">Customer: </span>}
                <Link
                  href={`/customers?c=${call.customer.id}`}
                  className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {name ? "Open customer" : (call.customer.name ?? (call.customer.phoneE164 ? formatPhone(call.customer.phoneE164) : "Unknown caller"))}
                </Link>
              </p>
            )}
          </div>
          {inToday && (
            <Link
              href={`/calls/${call.id}`}
              className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Open full page
            </Link>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {reason === "urgent" && <UrgentBadge />}
          <FollowUpBadge value={call.followUpStatus} />
          <StatusBadge value={call.status} />
          <DispositionBadge value={call.disposition} />
        </div>
        {why.reason && (
          // The card's own status line (a dot and the words), not a coloured bar: the card in the list already says the same thing.
          <p className={cn("flex items-center gap-1.5 text-sm font-medium", why.reason === "urgent" ? "text-urgent" : "text-warning")}>
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current" />
            <span>
              Why it is here: {why.reason === "flagged" && why.from === null && feedback.latest ? feedbackNeedLine(feedback.latest) : NEED_REASON_LABEL[why.reason]}
              {why.from !== null && ` (from the ${why.from} call)`}
            </span>
          </p>
        )}
        <OtherCalls calls={others} />
        <CallActions
          callId={call.id}
          followUpStatus={call.followUpStatus}
          needsYou={reason !== null}
          callerE164={call.callerE164}
          withheld={call.callerWithheld}
          label={number}
          callBack={asked && { other: asked.number ? { e164: asked.number, display: formatPhone(asked.number) } : null, bestTime: asked.bestTime }}
        />
        <CallFeedback callId={call.id} mine={feedback.mine} />
      </div>

      <div className={inToday ? "flex min-w-0 flex-col gap-6" : "grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]"}>
        <div className="flex min-w-0 flex-col gap-6">
          <Card className="gap-3">
            <CardHeader><CardTitle as={sectionLevel} className="text-base">Summary</CardTitle></CardHeader>
            <CardContent>
              <p className="text-sm leading-relaxed break-words">{call.summary ?? (refused ? "No summary is kept because the caller declined recording." : "No summary was produced for this call.")}</p>
            </CardContent>
          </Card>

          <Card className="gap-3">
            <CardHeader><CardTitle as={sectionLevel} className="text-base">Recording</CardTitle></CardHeader>
            <CardContent><Recording call={call} /></CardContent>
          </Card>

          <Card className="gap-3">
            <CardHeader><CardTitle as={sectionLevel} className="text-base">Transcript</CardTitle></CardHeader>
            <CardContent>
              {call.turns.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {refused
                    ? "No transcript is kept because the caller declined recording."
                    : call.hasFullSnapshot ? "The provider returned no transcript for this call." : "The transcript arrives when the call finishes processing."}
                </p>
              ) : (
                <ol className="flex flex-col gap-4" aria-label="Transcript">
                  {call.turns.map((t) => {
                    const offset = offsetLabel(t.startedAt, call.startedAt);
                    return (
                      <li key={t.seq} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3 text-sm">
                        <div className="flex flex-col">
                          <span className={t.speaker === "caller" ? "font-semibold" : "font-semibold text-primary"}>
                            {t.speaker === "caller" ? "Caller" : "Receptionist"}
                          </span>
                          {offset && <span className="tabular text-xs text-muted-foreground">{offset}</span>}
                        </div>
                        <p className="leading-relaxed break-words">{t.text}</p>
                      </li>
                    );
                  })}
                </ol>
              )}
            </CardContent>
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader><CardTitle as={sectionLevel} className="text-base">Call details</CardTitle></CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Dialed</dt><dd className="break-words">{formatPhone(call.dialedE164)}</dd>
                <dt className="text-muted-foreground">Ended</dt><dd>{formatDateTime(call.endedAt, timeZone)}</dd>
                {call.transferredToE164 && (<><dt className="text-muted-foreground">Transferred to</dt><dd>{formatPhone(call.transferredToE164)}</dd></>)}
                <dt className="text-muted-foreground">Recording consent</dt>
                <dd>{consentLabel(call.consentState)}</dd>
              </dl>
              <CallTextStatus callId={call.id} />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
