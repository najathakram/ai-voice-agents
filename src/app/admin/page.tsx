import Link from "next/link";
import { Suspense } from "react";
import { AdminFrame } from "@/components/admin/admin-frame";
import { MetricsPanel } from "@/components/ops/metrics-panel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { createClient } from "@/lib/supabase/server";
import { fetchOpsMetricsAdmin } from "@/modules/ops/metrics";
import { requirePlatformAdmin } from "@/modules/platform/context";
import { STATUS_LABEL, createdLabel } from "@/modules/platform/model";
import { alertKindLabel } from "@/modules/platform/billing-health";
import { loadBillingLines, loadPausedSenders, loadTenants } from "@/modules/platform/queries";

export const metadata = { title: "Businesses" };

async function TenantsContent() {
  await requirePlatformAdmin();
  const [tenants, billing, paused, metrics] = await Promise.all([
    loadTenants(),
    loadBillingLines(),
    loadPausedSenders(),
    // The function behind it refuses anyone who is not a platform admin at aal2; a failure shows a line, not a broken page.
    createClient().then(fetchOpsMetricsAdmin).catch(() => null),
  ]);
  return (
    <AdminFrame>
      <div className="flex flex-wrap items-center gap-4">
        <h1 className="text-2xl font-semibold">Businesses</h1>
        <Button asChild className="ml-auto min-h-11">
          <Link href="/admin/tenants/new">New business</Link>
        </Button>
      </div>
      <div className="mt-6" data-testid="admin-metrics">
        {metrics ? (
          <MetricsPanel metrics={metrics} />
        ) : (
          <p className="text-sm text-muted-foreground">Operations metrics could not be loaded. Reload the page to try again.</p>
        )}
      </div>
      <section aria-labelledby="billing-health" className="mt-6" data-testid="admin-billing-health">
        <h2 id="billing-health" className="text-base font-semibold">
          Billing
        </h2>
        {billing === null || billing.quiet ? (
          <p className="mt-1 text-sm text-muted-foreground">
            {billing ? billing.lines[0] : "Billing status could not be loaded. Reload the page to try again."}
          </p>
        ) : (
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-sm">
            {billing.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {billing && billing.waiting.length > 0 && (
          <ul className="mt-2 flex flex-col text-sm" aria-label="Alerts waiting">
            {billing.waiting.map((a, i) => {
              const name = tenants?.find((t) => t.id === a.tenantId)?.name;
              return (
                <li key={i}>
                  {a.tenantId ? (
                    <Link href={`/admin/tenants/${a.tenantId}`} className="inline-flex min-h-11 items-center underline underline-offset-4">
                      {name ?? "A business"}: {alertKindLabel(a.kind)}
                    </Link>
                  ) : (
                    <span className="inline-flex min-h-11 items-center">{alertKindLabel(a.kind)}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {(paused === null || paused.length > 0) && (
        <section aria-labelledby="paused-senders" className="mt-6" data-testid="admin-paused-senders">
          <h2 id="paused-senders" className="text-base font-semibold">
            Paused text senders
          </h2>
          {paused === null ? (
            <p className="mt-1 text-sm text-muted-foreground">Paused text senders could not be loaded. Reload the page to try again.</p>
          ) : (
            <ul className="mt-1 flex flex-col text-sm">
              {paused.map((s, i) => (
                <li key={i}>
                  {s.tenantId ? (
                    <Link href={`/admin/tenants/${s.tenantId}`} className="inline-flex min-h-11 items-center underline underline-offset-4">
                      {s.name ?? "A business"}: {s.reason}
                    </Link>
                  ) : (
                    <span className="inline-flex min-h-11 items-center">Platform sender: {s.reason}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {tenants === null ? (
        <p className="mt-6 text-sm text-muted-foreground">The list could not be loaded. Reload the page to try again.</p>
      ) : tenants.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground" data-testid="admin-empty">
          No businesses yet. Create the first one.
        </p>
      ) : (
        <div className="mt-6 min-w-0 overflow-x-auto rounded-lg border">
          <Table data-testid="admin-tenants">
            <TableHeader>
              <TableRow>
                <TableHead>Business</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Active people</TableHead>
                <TableHead className="text-right">Open invitations</TableHead>
                <TableHead className="text-right">Calls answered, 7 days</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tenants.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="font-medium">
                    <Link href={`/admin/tenants/${t.id}`} className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
                      {t.name}
                    </Link>
                  </TableCell>
                  <TableCell>{STATUS_LABEL[t.status]}</TableCell>
                  <TableCell>{createdLabel(t.createdAt, t.timezone)}</TableCell>
                  <TableCell className="text-right">{t.activeMembers}</TableCell>
                  <TableCell className="text-right">{t.openInvitations}</TableCell>
                  <TableCell className="text-right">{t.answered7d}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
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
