import { redirect, notFound } from "next/navigation";
import { Suspense } from "react";
import { AdminFrame } from "@/components/admin/admin-frame";
import { VerifyForm } from "@/components/admin/verify-form";
import { Skeleton } from "@/components/ui/skeleton";
import { loadAdminState } from "@/modules/platform/context";
import { NOT_SET_UP } from "@/modules/platform/model";

export const metadata = { title: "Check your code" };

/**
 * The only /admin page open below aal2. An admin with a verified factor types the code here; an admin row with no factor
 * is told access is not set up; anyone else gets the ordinary not-found page.
 */
async function VerifyContent() {
  const state = await loadAdminState();
  if (state.access === "signed_out") redirect("/auth/login");
  if (state.access === "not_admin") notFound();
  if (state.access === "ok") redirect("/admin");
  return (
    <AdminFrame>
      <div className="flex max-w-md flex-col gap-4">
        {state.access === "needs_code" && state.factorId ? (
          <>
            <h1 className="text-2xl font-semibold">Check your code</h1>
            <p className="text-sm text-muted-foreground">Open your authenticator app and enter the 6 digit code to use the admin console.</p>
            <VerifyForm factorId={state.factorId} />
          </>
        ) : (
          <>
            <h1 className="text-2xl font-semibold">Admin access</h1>
            <p className="text-sm" data-testid="admin-not-set-up">
              {NOT_SET_UP}
            </p>
          </>
        )}
      </div>
    </AdminFrame>
  );
}

export default function AdminVerifyPage() {
  return (
    <Suspense fallback={<Skeleton className="m-8 h-48 max-w-md" aria-busy="true" />}>
      <VerifyContent />
    </Suspense>
  );
}
