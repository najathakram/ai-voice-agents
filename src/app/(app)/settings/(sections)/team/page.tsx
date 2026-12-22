import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { TeamScreen } from "@/components/team/team-screen";
import { Skeleton } from "@/components/ui/skeleton";
import { invitesHeld, loadBookableUserIds, loadRoster } from "@/modules/team/queries";
import { requireMembership } from "@/modules/tenancy/context";
import { canOpenSection } from "../../sections";

export const metadata = { title: "Team" };

async function TeamContent() {
  const { active } = await requireMembership();
  // Owners edit, managers read, staff get the permission state. The layout checks too; this page does not rely on it.
  if (!canOpenSection(active.role, "team")) return <SettingsPermissionState />;
  const owner = active.role === "owner";
  const [roster, held, bookable] = await Promise.all([
    loadRoster(active.tenantId, active.tenant.timezone),
    owner ? invitesHeld(active.tenantId) : false,
    owner ? loadBookableUserIds(active.tenantId) : [],
  ]);
  if (!roster) {
    return (
      <div className="flex max-w-xl flex-col gap-2 rounded-lg border bg-card p-6" role="group" aria-label="Team">
        <h1 className="text-2xl font-semibold">Team</h1>
        <p className="text-sm text-muted-foreground">The team could not be loaded. Reload the page to try again.</p>
      </div>
    );
  }
  return (
    <TenantStamp id={active.tenantId}>
      <TeamScreen canEdit={owner} members={roster.members} invitations={roster.invitations} invitesHeld={held} bookableUserIds={bookable} />
    </TenantStamp>
  );
}

export default function TeamSettingsPage() {
  return (
    <Suspense
      fallback={
        <div role="group" className="flex max-w-3xl flex-col gap-4" aria-busy="true" aria-label="Loading the team">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-48 w-full" />
        </div>
      }
    >
      <TeamContent />
    </Suspense>
  );
}
