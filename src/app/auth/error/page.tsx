import Link from "next/link";
import { Suspense } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const MESSAGES: Record<string, string> = {
  link_invalid:
    "This sign-in link is invalid or has expired. Ask your administrator to send a new invitation, or reset your password.",
  link_missing: "This sign-in link is incomplete. Open the link from your email again.",
  no_membership:
    "Your account is not linked to an active business. Contact your administrator.",
};

async function ErrorContent({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { reason } = await searchParams;
  const message =
    (reason && MESSAGES[reason]) ?? "Something went wrong while signing you in.";
  return <p className="text-sm text-muted-foreground">{message}</p>;
}

export default function Page({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <Card>
          <CardHeader>
            <CardTitle as="h1" className="text-2xl">We couldn&apos;t sign you in</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Suspense>
              <ErrorContent searchParams={searchParams} />
            </Suspense>
            <Link href="/auth/login" className="text-sm underline underline-offset-4">
              Back to sign in
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
