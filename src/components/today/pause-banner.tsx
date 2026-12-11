import Link from "next/link";
import { Pause } from "lucide-react";
import { TONE_CLASS } from "@/components/pause/tone";
import { loadPauseView } from "@/modules/pause/queries";
import type { MemberRole } from "@/modules/tenancy/model";

/**
 * The pause line at the top of Today. It shows exactly what the Pause section shows (both call `pauseView`), and
 * nothing at all while the receptionist is simply answering. Staff read the text; owners and managers also get a
 * link to the Pause section. The wrapper is always mounted so a change is announced when the screen refreshes
 * (L-015); when empty it takes no room.
 */
export async function PauseBanner({ tenantId, role }: { tenantId: string; role: MemberRole }) {
  const loaded = await loadPauseView(tenantId);
  const view = loaded && loaded.view.key !== "answering" ? loaded.view : null;
  const canManage = role === "owner" || role === "manager";
  return (
    <div aria-live="polite" data-testid="pause-banner-region" className="empty:-mb-6">
      {view && (
        <div
          data-testid="pause-banner"
          data-view={view.key}
          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg p-4 ${TONE_CLASS[view.tone]}`}
        >
          <div className="flex min-w-0 items-start gap-3">
            <Pause aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="font-medium">{view.title}</p>
              {view.detail && <p className="text-sm text-muted-foreground">{view.detail}</p>}
            </div>
          </div>
          {canManage && (
            <Link
              href="/settings/pause"
              className="inline-flex min-h-11 items-center rounded-md border bg-background px-4 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              {view.tryAgain ? "Open Pause settings" : "Manage pause"}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
