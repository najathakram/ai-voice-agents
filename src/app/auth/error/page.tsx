import Link from "next/link";
import { Suspense } from "react";
import { AuthSignOut } from "@/components/auth-sign-out";
import { NewLinkOffer } from "@/components/team/new-link-offer";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { errorMessage } from "./messages";
import { invitationIsOpen } from "@/modules/team/queries";
import { SIGNUP_OPEN } from "@/lib/site";

/** True when the signed-in person's own active memberships are all in suspended businesses. Anything unreadable is false (the general words). */
async function onlySuspended(): Promise<boolean> {
  try {
    const supabase = await createClient();
    const userId = (await supabase.auth.getClaims()).data?.claims?.sub;
    if (!userId) return false;
    // A suspended business's row is hidden by RLS (is_member), so join nothing: on this page (no usable membership) any own active
    // membership left can only belong to a suspended business. Reads only the caller's own rows.
    const { data, error } = await supabase.from("memberships").select("tenant_id").eq("user_id", userId).eq("active", true);
    return !error && (data?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

async function ErrorCard({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; inv?: string }>;
}) {
  const { reason, inv } = await searchParams;
  // A signed-in person with no business gets Sign out, not a link back to a sign-in page that sends them here again.
  const noAccess = reason === "no_membership";
  const message = errorMessage(reason, noAccess && (await onlySuspended()));
  // An expired invitation link: offer a new one when the invitation is still open. It goes only to the invitation's own address.
  const offerNewLink = reason === "link_invalid" && inv ? await invitationIsOpen(inv) : false;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-2xl">
          {noAccess ? "You no longer have access to this business" : "We couldn\u2019t sign you in"}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{message}</p>
        {offerNewLink && inv && <NewLinkOffer invitationId={inv} />}
        {SIGNUP_OPEN && reason === "link_invalid" && !inv && (
          <Link href="/auth/sign-up" className="text-sm underline underline-offset-4">
            Start again
          </Link>
        )}
        {reason === "reset_invalid" && (
          <Link href="/auth/forgot-password" className="text-sm underline underline-offset-4">
            Ask for a new link
          </Link>
        )}
        {noAccess ? (
          <AuthSignOut />
        ) : (
          <Link href="/auth/login" className="text-sm underline underline-offset-4">
            Back to sign in
          </Link>
        )}
      </CardContent>
    </Card>
  );
}

export default function Page({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; inv?: string }>;
}) {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <Suspense>
          <ErrorCard searchParams={searchParams} />
        </Suspense>
      </div>
    </div>
  );
}
