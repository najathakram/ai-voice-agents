import { Suspense } from "react";
import { SchedulingScreen } from "@/components/settings/scheduling/scheduling-screen";
import { dayInZone, type MemberOption } from "@/components/settings/scheduling/model";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { Skeleton } from "@/components/ui/skeleton";
import { timeZoneLabel } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { loadSetup } from "@/modules/scheduling/queries";
import type { SchedulingSetup } from "@/modules/scheduling/types";
import { loadRoster } from "@/modules/team/queries";
import { requireMembership } from "@/modules/tenancy/context";
import { canOpenSection } from "../../sections";

export const metadata = { title: "Scheduling settings" };

async function readSetup(tenantId: string): Promise<SchedulingSetup | null> {
  try {
    return await loadSetup(await createClient(), tenantId);
  } catch {
    return null;
  }
}

/** Team members a person can be linked to. Null when the list cannot be read: the screen then says linking is unavailable. */
async function readMembers(tenantId: string, timeZone: string): Promise<MemberOption[] | null> {
  try {
    const roster = await loadRoster(tenantId, timeZone);
    return roster ? roster.members.map((m) => ({ userId: m.userId, name: m.name, email: m.email, active: m.active })) : null;
  } catch {
    return null;
  }
}

async function SchedulingContent() {
  const { active } = await requireMembership();
  // Owners and managers edit; staff get the permission state. The layout checks too; this page does not rely on it.
  if (!canOpenSection(active.role, "scheduling")) return <SettingsPermissionState />;
  const [setup, members] = await Promise.all([readSetup(active.tenantId), readMembers(active.tenantId, active.tenant.timezone)]);
  if (!setup) {
    return (
      <div className="flex max-w-xl flex-col gap-2 rounded-lg border bg-card p-6" role="group" aria-label="Scheduling">
        <h1 className="text-2xl font-semibold">Scheduling</h1>
        <p className="text-sm text-muted-foreground">Scheduling settings could not be loaded. Reload the page to try again.</p>
      </div>
    );
  }
  return (
    <SchedulingScreen
      setup={setup}
      members={members}
      today={dayInZone(new Date(), active.tenant.timezone)}
      timezoneLabel={timeZoneLabel(active.tenant.timezone)}
    />
  );
}

export default function SchedulingSettingsPage() {
  return (
    <Suspense
      fallback={
        <div role="group" className="flex max-w-3xl flex-col gap-4" aria-busy="true" aria-label="Loading scheduling settings">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      }
    >
      <SchedulingContent />
    </Suspense>
  );
}
