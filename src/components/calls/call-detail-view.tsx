import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CallActions } from "@/components/calls/call-actions";
import { CallFeedback } from "@/components/calls/call-feedback";
import { OtherCalls, type OtherCall } from "@/components/today/other-calls";
import { DispositionBadge, FollowUpBadge, StatusBadge } from "@/components/calls/status-badges";
import { formatDateTime, formatDuration, formatPhone, offsetLabel } from "@/lib/format";
import type { CallDetail } from "@/modules/calls/queries";
import type { CallFeedbackView } from "@/modules/calls/feedback-queries";
import { feedbackNeedLine } from "@/modules/calls/feedback";
import { NEED_REASON_LABEL, needReason } from "@/modules/calls/triage";

const RECORDING_COPY: Record<CallDetail["recordingState"], string> = {
  none: "No recording exists for this call.",
  pending: "The recording has not been stored yet. It appears here once it has been copied to secure storage.",
  available: "",
  failed: "The recording could not be retrieved.",
  deleted: "The recording was deleted under your retention policy.",
  withheld: "This call was not recorded because the caller declined recording.",
};

function Recording({ call }: { call: CallDetail }) {
  if (call.consentState === "refused") {
    return <p className="text-sm text-muted-foreground">{RECORDING_COPY.withheld}</p>;
  }
  if (call.recordingState === "available" && call.audioUrl) {
    return (
      <audio controls preload="none" src={call.audioUrl} className="w-full" aria-label="Call recording">
        Your browser cannot play this recording.
      </audio>
    );
  }
  return <p className="text-sm text-muted-foreground">{RECORDING_COPY[call.recordingState] || RECORDING_COPY.none}</p>;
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
  const sectionLevel = headingLevel === "h1" ? "h2" : "h3";
  const reason = needReason(call);
  const number = formatPhone(call.callerE164, call.callerWithheld);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <Heading tabIndex={-1} data-call-heading className="text-2xl font-semibold tracking-tight break-words outline-none">{number}</Heading>
            <p className="tabular text-sm text-muted-foreground">
              {formatDateTime(call.startedAt ?? call.sortAt, timeZone)} · {formatDuration(call.durationSeconds)}
            </p>
            {call.customer && (
              <p className="text-sm">
                <span className="text-muted-foreground">Customer: </span>
                <Link
                  href={`/customers?c=${call.customer.id}`}
                  className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {call.customer.name ?? (call.customer.phoneE164 ? formatPhone(call.customer.phoneE164) : "Unknown caller")}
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
          <FollowUpBadge value={call.followUpStatus} />
          <StatusBadge value={call.status} />
          <DispositionBadge value={call.disposition} />
        </div>
        {reason && (
          <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm font-medium text-warning">
            Why it is here: {reason === "flagged" && feedback.latest ? feedbackNeedLine(feedback.latest) : NEED_REASON_LABEL[reason]}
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
        />
        <CallFeedback callId={call.id} mine={feedback.mine} />
      </div>

      <div className={inToday ? "flex min-w-0 flex-col gap-6" : "grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]"}>
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <CardHeader><CardTitle as={sectionLevel} className="text-base">Summary</CardTitle></CardHeader>
            <CardContent>
              <p className="text-sm leading-relaxed break-words">{call.summary ?? "No summary was produced for this call."}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle as={sectionLevel} className="text-base">Recording</CardTitle></CardHeader>
            <CardContent><Recording call={call} /></CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle as={sectionLevel} className="text-base">Transcript</CardTitle></CardHeader>
            <CardContent>
              {call.turns.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {call.hasFullSnapshot ? "The provider returned no transcript for this call." : "The transcript arrives when the call finishes processing."}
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
                <dd>{call.consentState === "granted" ? "Given" : call.consentState === "refused" ? "Declined" : "Not asked"}</dd>
              </dl>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
