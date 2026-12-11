import Link from "next/link";
import { Suspense } from "react";
import { AuthSignOut } from "@/components/auth-sign-out";
import { NewLinkOffer } from "@/components/team/new-link-offer";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { invitationIsOpen } from "@/modules/team/queries";

const MESSAGES: Record<string, string> = {
  link_invalid:
    "This sign-in link is invalid or has expired. Ask your administrator to send a new invitation, or reset your password.",
  link_missing: "This sign-in link is incomplete. Open the link from your email again.",
  no_membership:
    "Your account is not linked to an active business. Contact your administrator if you think this is a mistake.",
};

async function ErrorCard({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; inv?: string }>;
}) {
  const { reason, inv } = await searchParams;
  const message =
    (reason && MESSAGES[reason]) ?? "Something went wrong while signing you in.";
  // A signed-in person with no business gets Sign out, not a link back to a sign-in page that sends them here again.
  const noAccess = reason === "no_membership";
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
