import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { BusinessSettingsForm } from "@/components/settings/business-settings";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { Skeleton } from "@/components/ui/skeleton";
import { loadBusinessSettings } from "@/modules/settings/queries";
import { voicemailForInput } from "@/modules/settings/business";
import { timeZoneLabel } from "@/lib/format";
import { requireMembership } from "@/modules/tenancy/context";
import { canOpenSection } from "../../sections";

export const metadata = { title: "Business settings" };

async function BusinessContent() {
  const { active } = await requireMembership();
  // Owners edit, managers read, staff get the permission state. The layout checks too; this page does not rely on it.
  if (!canOpenSection(active.role, "business")) return <SettingsPermissionState />;
  const settings = await loadBusinessSettings(active.tenantId);
  if (!settings) {
    return (
      <div className="flex max-w-xl flex-col gap-2 rounded-lg border bg-card p-6" role="group" aria-label="Business settings">
        <h1 className="text-2xl font-semibold">Business</h1>
        <p className="text-sm text-muted-foreground">These settings could not be loaded. Reload the page to try again.</p>
      </div>
    );
  }
  return (
    <TenantStamp id={active.tenantId}>
    <BusinessSettingsForm
      canEdit={active.role === "owner"}
      settings={{ ...settings, voicemailDisplay: voicemailForInput(settings.voicemailNumber), timezoneLabel: timeZoneLabel(settings.timezone) }}
    />
    </TenantStamp>
  );
}

export default function BusinessSettingsPage() {
  return (
    <Suspense
      fallback={
        <div role="group" className="flex max-w-xl flex-col gap-4" aria-busy="true" aria-label="Loading business settings">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <BusinessContent />
    </Suspense>
  );
}
