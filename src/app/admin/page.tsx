import Link from "next/link";
import { Suspense } from "react";
import { AdminFrame } from "@/components/admin/admin-frame";
import { BusinessList } from "@/components/admin/business-list";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { requirePlatformAdmin } from "@/modules/platform/context";
import { createdDateLabel } from "@/modules/platform/model";
import { alertKindLabel } from "@/modules/platform/billing-health";
import { loadBillingLines, loadPausedSenders, loadTenants } from "@/modules/platform/queries";

export const metadata = { title: "Businesses" };

const LINK = "inline-flex min-h-11 items-center underline underline-offset-4";

async function TenantsContent() {
  await requirePlatformAdmin();
  const [tenants, billing, paused] = await Promise.all([loadTenants(), loadBillingLines(), loadPausedSenders()]);
  const needsYou: React.ReactNode[] = [];
  billing?.waiting.forEach((a, i) => {
    const name = tenants?.find((t) => t.id === a.tenantId)?.name;
    needsYou.push(
      <li key={`w${i}`}>
        {a.tenantId ? (
          <Link href={`/admin/tenants/${a.tenantId}`} className={LINK}>
            {name ?? "A business"}: {alertKindLabel(a.kind)}
          </Link>
        ) : (
          <span className="inline-flex min-h-11 items-center">{alertKindLabel(a.kind)}</span>
        )}
      </li>,
    );
  });
  paused?.forEach((s, i) => {
    needsYou.push(
      <li key={`p${i}`}>
        {s.tenantId ? (
          <Link href={`/admin/tenants/${s.tenantId}`} className={LINK}>
            {s.name ?? "A business"}: {s.reason}
          </Link>
        ) : (
          <span className="inline-flex min-h-11 items-center">Platform sender: {s.reason}</span>
        )}
      </li>,
    );
  });
  if (billing && !billing.quiet && billing.waiting.length === 0) {
    needsYou.push(
      <li key="billing">
        <Link href="/admin/operations" className={LINK}>
          Billing needs a look
        </Link>
      </li>,
    );
  }
  if (billing === null || paused === null) {
    needsYou.push(
      <li key="unloaded">
        <Link href="/admin/operations" className={LINK}>
          Some alerts could not be loaded. Open Operations.
        </Link>
      </li>,
    );
  }
  return (
    <AdminFrame>
      <div className="flex flex-wrap items-center gap-4">
        <h1 className="text-2xl font-semibold">Businesses</h1>
        <Button asChild className="ml-auto min-h-11">
          <Link href="/admin/tenants/new">New business</Link>
        </Button>
      </div>
      {needsYou.length > 0 && (
        <section aria-labelledby="needs-you" className="mt-6" data-testid="admin-needs-you">
          <h2 id="needs-you" className="text-base font-semibold">
            Needs you
          </h2>
          <ul className="mt-1 flex flex-col text-sm">{needsYou}</ul>
        </section>
      )}
      {tenants === null ? (
        <p className="mt-6 text-sm text-muted-foreground">The list could not be loaded. Reload the page to try again.</p>
      ) : tenants.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground" data-testid="admin-empty">
          No businesses yet. Create the first one.
        </p>
      ) : (
        <BusinessList rows={tenants.map((t) => ({ id: t.id, name: t.name, slug: t.slug, status: t.status, created: createdDateLabel(t.createdAt, t.timezone), activeMembers: t.activeMembers, openInvitations: t.openInvitations, answered7d: t.answered7d }))} />
      )}
    </AdminFrame>
  );
}

export default function AdminPage() {
  return (
    <Suspense fallback={<Skeleton className="m-8 h-64" aria-busy="true" />}>
      <TenantsContent />
    </Suspense>
  );
}
