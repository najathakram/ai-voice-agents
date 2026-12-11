import { Suspense } from "react";
import { AdminFrame } from "@/components/admin/admin-frame";
import { NewTenantForm } from "@/components/admin/new-tenant-form";
import { Skeleton } from "@/components/ui/skeleton";
import { requirePlatformAdmin } from "@/modules/platform/context";

export const metadata = { title: "New business" };

async function NewTenantContent() {
  await requirePlatformAdmin();
  return (
    <AdminFrame>
      <h1 className="mb-6 text-2xl font-semibold">New business</h1>
      <NewTenantForm />
    </AdminFrame>
  );
}

export default function NewTenantPage() {
  return (
    <Suspense fallback={<Skeleton className="m-8 h-64" aria-busy="true" />}>
      <NewTenantContent />
    </Suspense>
  );
}
