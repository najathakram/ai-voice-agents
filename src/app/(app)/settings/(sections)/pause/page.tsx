import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { PauseScreen, type PauseScreenHistory, type PauseScreenScheduled } from "@/components/pause/pause-screen";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime, timeZoneLabel } from "@/lib/format";
import { dayLabel, localDate, routingIsActive, scheduleWindowLabel } from "@/modules/pause/present";
import { loadHistory, loadPauseView, loadScheduledPauses } from "@/modules/pause/queries";
import type { HistoryEntry } from "@/modules/pause/types";
import { requireMembership } from "@/modules/tenancy/context";
import { canOpenSection } from "../../sections";

export const metadata = { title: "Pause" };

const ACTION_TEXT: Record<string, string> = {
  "pause.started": "Paused the receptionist",
  "pause.resumed": "Turned the receptionist back on",
  "pause.reopened": "Put a pause back (undo)",
};

function historyText(h: HistoryEntry): string {
  const span = h.firstDay && h.lastDay ? ` from ${dayLabel(h.firstDay)} to ${dayLabel(h.lastDay)}` : "";
  if (h.action === "pause.scheduled") return `Scheduled a pause${span}`;
  if (h.action === "pause.cancelled") return `Cancelled a scheduled pause${span}`;
  return ACTION_TEXT[h.action] ?? "Changed the pause";
}

async function PauseContent() {
  const { active } = await requireMembership();
  // Owners and managers use this page; staff see the banner on Today only. The layout checks too, this page does not rely on it.
  if (!canOpenSection(active.role, "pause")) return <SettingsPermissionState />;

  const now = new Date();
  const tenantId = active.tenantId;
  const [loaded, scheduled, history] = await Promise.all([loadPauseView(tenantId, now), loadScheduledPauses(tenantId, now), loadHistory(tenantId)]);
  if (!loaded) {
    return (
      <div className="flex max-w-xl flex-col gap-2 rounded-lg border bg-card p-6" role="group" aria-label="Pause">
        <h1 className="text-2xl font-semibold">Pause</h1>
        <p className="text-sm text-muted-foreground">Pause settings could not be loaded. Reload the page to try again.</p>
      </div>
    );
  }
  const { state, view, routing } = loaded;
  const tz = state.timezone;
  const today = localDate(now.toISOString(), tz);

  const scheduledItems: PauseScreenScheduled[] = scheduled.map((p) => ({
    id: p.id,
    window: scheduleWindowLabel(p.firstDay, p.lastDay),
    zone: timeZoneLabel(p.timezone),
    running: p.firstDay <= localDate(now.toISOString(), p.timezone),
  }));
  const historyItems: PauseScreenHistory[] = history.map((h) => ({
    id: h.id,
    text: historyText(h),
    who: h.actorKind === "service" ? "oiee" : (h.actorEmail ?? "A team member"),
    when: formatDateTime(h.at, tz),
  }));

  return (
    <TenantStamp id={active.tenantId}>
    <PauseScreen
      view={view}
      paused={state.paused}
      kind={state.kind}
      hasVoicemail={state.voicemailNumber !== null}
      routingActive={routingIsActive(routing)}
      today={today}
      zoneLabel={timeZoneLabel(tz)}
      scheduled={scheduledItems}
      history={historyItems}
    />
    </TenantStamp>
  );
}

export default function PausePage() {
  return (
    <Suspense
      fallback={
        <div role="group" className="flex max-w-xl flex-col gap-4" aria-busy="true" aria-label="Loading pause settings">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      }
    >
      <PauseContent />
    </Suspense>
  );
}
