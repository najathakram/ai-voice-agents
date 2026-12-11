import Link from "next/link";
import { Suspense } from "react";
import { AdminFrame } from "@/components/admin/admin-frame";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { requirePlatformAdmin } from "@/modules/platform/context";
import { STATUS_LABEL } from "@/modules/platform/model";
import { loadTenants } from "@/modules/platform/queries";

export const metadata = { title: "Businesses" };

async function TenantsContent() {
  await requirePlatformAdmin();
  const tenants = await loadTenants();
  return (
    <AdminFrame>
      <div className="flex flex-wrap items-center gap-4">
        <h1 className="text-2xl font-semibold">Businesses</h1>
        <Button asChild className="ml-auto min-h-11">
          <Link href="/admin/tenants/new">New business</Link>
        </Button>
      </div>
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
                  <TableCell>{formatDateTime(t.createdAt, t.timezone)}</TableCell>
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
