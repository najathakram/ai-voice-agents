import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { FollowUpControl } from "@/components/calls/follow-up-control";
import { DispositionBadge, FollowUpBadge, StatusBadge } from "@/components/calls/status-badges";
import { formatDateTime, formatDuration, formatPhone, offsetLabel } from "@/lib/format";
import { getCall, type CallDetail } from "@/modules/calls/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Call detail" };

const RECORDING_COPY: Record<CallDetail["recordingState"], string> = {
  none: "No recording exists for this call.",
  pending: "The recording has not been stored yet. It appears here once it has been copied to secure storage.",
  available: "",
  failed: "The recording could not be retrieved. Support has been notified by the failed-job alert.",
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

async function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireMembership();
  const call = await getCall(ctx.active.tenantId, id);
  if (!call) notFound();
  const tz = ctx.active.tenant.timezone;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <Link href="/calls" className="inline-flex min-h-10 w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden="true" /> All calls
        </Link>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{formatPhone(call.callerE164, call.callerWithheld)}</h1>
            <p className="tabular text-sm text-muted-foreground">
              {formatDateTime(call.startedAt ?? call.sortAt, tz)} · {formatDuration(call.durationSeconds)}
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <StatusBadge value={call.status} />
            <DispositionBadge value={call.disposition} />
            <FollowUpBadge value={call.followUpStatus} />
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {/* Actions first in DOM and focus order, so a long transcript never buries them; right column at lg. */}
        <div className="flex flex-col gap-6 lg:col-start-2 lg:row-start-1">
          <Card>
            <CardHeader><CardTitle className="text-base">Follow-up</CardTitle></CardHeader>
            <CardContent><FollowUpControl callId={call.id} current={call.followUpStatus} /></CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="text-base">Call details</CardTitle></CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Dialed</dt><dd className="break-words">{formatPhone(call.dialedE164)}</dd>
                <dt className="text-muted-foreground">Ended</dt><dd>{formatDateTime(call.endedAt, tz)}</dd>
                {call.transferredToE164 && (<><dt className="text-muted-foreground">Transferred to</dt><dd>{formatPhone(call.transferredToE164)}</dd></>)}
                <dt className="text-muted-foreground">Recording consent</dt>
                <dd>{call.consentState === "granted" ? "Given" : call.consentState === "refused" ? "Declined" : "Not recorded"}</dd>
              </dl>
            </CardContent>
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-6 lg:col-start-1 lg:row-start-1">
          <Card>
            <CardHeader><CardTitle className="text-base">Summary</CardTitle></CardHeader>
            <CardContent>
              <p className="text-sm leading-relaxed">{call.summary ?? "No summary was produced for this call."}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Recording</CardTitle></CardHeader>
            <CardContent><Recording call={call} /></CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Transcript</CardTitle></CardHeader>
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

      </div>
    </div>
  );
}

export default function CallDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading call"><Skeleton className="h-10 w-64" /><Skeleton className="h-64 w-full" /></div>}>
      <Detail params={params} />
    </Suspense>
  );
}
