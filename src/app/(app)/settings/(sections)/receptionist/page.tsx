import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import { Suspense } from "react";
import { ReceptionistScreen } from "@/components/settings/receptionist/receptionist-screen";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { Skeleton } from "@/components/ui/skeleton";
import { localDate } from "@/modules/pause/present";
import { loadPublishView } from "@/modules/receptionist/publish-server";
import { loadKnowledge, loadPriceRules, loadTransfer } from "@/modules/receptionist/agent-queries";
import { requireMembership } from "@/modules/tenancy/context";
import { canOpenSection } from "../../sections";

export const metadata = { title: "Receptionist" };
// Publish and roll back run as actions of this page: up to ~20 provider calls of 8 s each. If the platform stops one early, the
// "update started" marker stays set and the screen says the last update did not finish; the next Publish completes it.
export const maxDuration = 300;

async function ReceptionistContent() {
  const { active } = await requireMembership();
  // Owners and managers use this page; staff get the permission state. The layout checks too, this page does not rely on it.
  if (!canOpenSection(active.role, "receptionist")) return <SettingsPermissionState />;
  const [knowledge, prices, transfer, publish] = await Promise.all([
    loadKnowledge(active.tenantId),
    loadPriceRules(active.tenantId),
    loadTransfer(active.tenantId),
    loadPublishView(active.tenantId, { name: active.tenant.name, timezone: active.tenant.timezone }),
  ]);
  return (
    <TenantStamp id={active.tenantId}>
    <ReceptionistScreen
      isOwner={active.role === "owner"}
      faqs={knowledge?.content?.faqs ?? []}
      revision={knowledge?.revision ?? null}
      draftId={knowledge?.draftId ?? null}
      baseId={knowledge?.baseId ?? null}
      hasDraft={knowledge?.hasDraft ?? false}
      isLive={knowledge?.isLive ?? false}
      knowledgeReadable={knowledge !== null}
      wording={knowledge?.wording ?? null}
      opening={knowledge?.opening ?? null}
      prices={prices}
      transfer={transfer}
      publish={publish}
      timezone={active.tenant.timezone}
      today={localDate(new Date().toISOString(), active.tenant.timezone)}
    />
    </TenantStamp>
  );
}

export default function ReceptionistPage() {
  return (
    <Suspense
      fallback={
        <div role="group" className="flex max-w-2xl flex-col gap-4" aria-busy="true" aria-label="Loading receptionist settings">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      }
    >
      <ReceptionistContent />
    </Suspense>
  );
}
