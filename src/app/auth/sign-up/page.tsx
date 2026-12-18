import Link from "next/link";
import { SignUpForm } from "@/components/sign-up-form";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { SIGNUP_OPEN } from "@/lib/site";
import { SIGNUP_CLOSED_BODY, SIGNUP_CLOSED_HEADING } from "@/modules/tenancy/signup-copy";

export const metadata = { title: "Create your account" };

export default function Page() {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        {SIGNUP_OPEN ? (
          <SignUpForm />
        ) : (
          <Card>
            <CardHeader>
              <h1 className="text-2xl leading-none font-semibold">{SIGNUP_CLOSED_HEADING}</h1>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="text-sm text-muted-foreground">{SIGNUP_CLOSED_BODY}</p>
              <Link href="/auth/login" className="text-sm underline underline-offset-4">
                Sign in
              </Link>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
