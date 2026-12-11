import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthSignOut } from "@/components/auth-sign-out";
import { JoinList } from "@/components/team/join-list";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { createClient } from "@/lib/supabase/server";
import { signInPathFor } from "@/lib/safe-redirect";
import { loadMyInvitations } from "@/modules/team/queries";

export const metadata = { title: "Join a business" };

/**
 * Where an invitation email lands. It needs a signed-in person, not a membership (that is the point: they have none
 * yet), so it lives outside the app shell. The list is matched by the database to the verified address of the session.
 */
async function JoinContent() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) redirect(signInPathFor("/join"));
  const email = typeof claims.email === "string" ? claims.email : null;
  const invitations = await loadMyInvitations();

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-2xl">
          Join a business
        </CardTitle>
        {email && <p className="text-sm text-muted-foreground break-all">Signed in as {email}.</p>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {invitations === null ? (
          <p className="text-sm text-muted-foreground">Your invitations could not be loaded. Reload the page to try again.</p>
        ) : invitations.length === 0 ? (
          <div className="flex flex-col gap-2" data-testid="join-empty">
            <p className="text-sm">You have no open invitations.</p>
            <p className="text-sm text-muted-foreground">
              If you expected one, check that you signed in with the address it was sent to, or ask the owner to send it again.
            </p>
          </div>
        ) : (
          <JoinList invitations={invitations} />
        )}
        <div className="flex flex-col gap-2 border-t pt-4">
          <Link href="/" className="text-sm underline underline-offset-4">
            Go to Today
          </Link>
          <Link href="/auth/update-password" className="text-sm underline underline-offset-4">
            Set a password so you can sign in next time
          </Link>
          <AuthSignOut />
        </div>
      </CardContent>
    </Card>
  );
}

export default function JoinPage() {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-md">
        <Suspense fallback={<Skeleton className="h-64 w-full" aria-busy="true" />}>
          <JoinContent />
        </Suspense>
      </div>
    </div>
  );
}
