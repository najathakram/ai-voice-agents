import Link from "next/link";
import { Suspense } from "react";
import { AdminFrame } from "@/components/admin/admin-frame";
import { MetricsPanel } from "@/components/ops/metrics-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { createClient } from "@/lib/supabase/server";
import { fetchOpsMetricsAdmin } from "@/modules/ops/metrics";
import { requirePlatformAdmin } from "@/modules/platform/context";
import { alertKindLabel } from "@/modules/platform/billing-health";
import { loadBillingLines, loadPausedSenders, loadTenants } from "@/modules/platform/queries";

export const metadata = { title: "Operations" };

async function OperationsContent() {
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
      {/* The metrics panel shows its own visible "Operations" heading, so this one is for screen readers only. */}
      <h1 className="sr-only">Operations</h1>
      <div data-testid="admin-metrics">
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
    </AdminFrame>
  );
}

export default function OperationsPage() {
  return (
    <Suspense fallback={<Skeleton className="m-8 h-64" aria-busy="true" />}>
      <OperationsContent />
    </Suspense>
  );
}
