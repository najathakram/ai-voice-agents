import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { SchedulingScreen } from "@/components/settings/scheduling/scheduling-screen";
import { dayInZone, type MemberOption } from "@/components/settings/scheduling/model";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { Skeleton } from "@/components/ui/skeleton";
import { timeZoneLabel } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { googleRedirectUri } from "@/modules/scheduling/connect";
import { isGoogleOutcome, type GoogleOutcome } from "@/modules/scheduling/google-words";
import { listCalendarLeftovers, loadSetup } from "@/modules/scheduling/queries";
import type { CalendarLeftover, SchedulingSetup } from "@/modules/scheduling/types";
import { getConfig } from "@/server/config";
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

/** The visits P26 says need a look (the Google rows list them). A failed read shows none rather than hiding the page. */
async function readLeftovers(tenantId: string): Promise<CalendarLeftover[]> {
  try {
    return await listCalendarLeftovers(await createClient(), tenantId);
  } catch {
    return [];
  }
}

/** Google sign-in is set up when the keys and a usable APP_BASE_URL are all there (the same test as the routes). */
async function googleConfigured(): Promise<boolean> {
  try {
    const env = await getConfig();
    return googleConfigFrom(env) !== null && googleRedirectUri(env.APP_BASE_URL) !== null;
  } catch {
    return false;
  }
}

async function SchedulingContent({ googleResult }: { googleResult: GoogleOutcome | null }) {
  const { active } = await requireMembership();
  // Owners and managers edit; staff get the permission state. The layout checks too; this page does not rely on it.
  if (!canOpenSection(active.role, "scheduling")) return <SettingsPermissionState />;
  const [setup, members, leftovers] = await Promise.all([
    readSetup(active.tenantId),
    readMembers(active.tenantId, active.tenant.timezone),
    readLeftovers(active.tenantId),
  ]);
  if (!setup) {
    return (
      <div className="flex max-w-xl flex-col gap-2 rounded-lg border bg-card p-6" role="group" aria-label="Scheduling">
        <h1 className="text-2xl font-semibold">Scheduling</h1>
        <p className="text-sm text-muted-foreground">Scheduling settings could not be loaded. Reload the page to try again.</p>
      </div>
    );
  }
  return (
    <TenantStamp id={active.tenantId}>
    <SchedulingScreen
      setup={setup}
      members={members}
      today={dayInZone(new Date(), active.tenant.timezone)}
      timezoneLabel={timeZoneLabel(active.tenant.timezone)}
      googleResult={googleResult}
      google={{
        configured: await googleConfigured(),
        isOwner: active.role === "owner",
        connections: setup.connections,
        leftovers,
        nowIso: new Date().toISOString(),
        timeZone: active.tenant.timezone,
      }}
    />
    </TenantStamp>
  );
}

export default async function SchedulingSettingsPage({ searchParams }: { searchParams: Promise<{ google?: string | string[] }> }) {
  // `?google=<code>` is what the callback sends us back with; only a known code is ever said.
  const raw = (await searchParams).google;
  const code = Array.isArray(raw) ? raw[0] : raw;
  const googleResult = isGoogleOutcome(code) ? code : null;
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
      <SchedulingContent googleResult={googleResult} />
    </Suspense>
  );
}
