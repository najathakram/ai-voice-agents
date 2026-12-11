import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SecurityForm } from "@/components/account/security-form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { createClient } from "@/lib/supabase/server";
import { signInPathFor } from "@/lib/safe-redirect";
import { parseAccess } from "@/modules/platform/model";

export const metadata = { title: "Account security" };

/** Any signed-in person may set up an authenticator app here. It needs a session, not a membership, so it sits outside the app shell. */
async function SecurityContent() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect(signInPathFor("/account/security"));
  // A platform admin may have no business at all: Today would only say so. The database says who is an admin.
  const access = await supabase.rpc("platform_access");
  const isAdmin = !access.error && parseAccess(access.data)?.adminRow === true;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-2xl">
          Account security
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <section aria-labelledby="totp-heading" className="flex flex-col gap-3">
          <h2 id="totp-heading" className="text-base font-semibold">
            Authenticator app
          </h2>
          <SecurityForm />
        </section>
        <Link href={isAdmin ? "/admin" : "/"} className="text-sm underline underline-offset-4">
          {isAdmin ? "Go to the admin console" : "Go to Today"}
        </Link>
      </CardContent>
    </Card>
  );
}

export default function AccountSecurityPage() {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-md">
        <Suspense fallback={<Skeleton className="h-64 w-full" aria-busy="true" />}>
          <SecurityContent />
        </Suspense>
      </div>
    </div>
  );
}
