"use client";

import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { VerifyForm } from "@/components/admin/verify-form";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export function UpdatePasswordForm({
  className,
  ...props
}: React.ComponentPropsWithoutRef<"div">) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const router = useRouter();
  // The authenticator factor to ask a code of first: undefined while checking, null when none is needed.
  const [factorId, setFactorId] = useState<string | null | undefined>(undefined);
  // True when the link made no session here: the reset was asked for in another browser, or the link has expired.
  const [noSession, setNoSession] = useState(false);

  // Auth refuses a new password from a session below aal2 once the person has an authenticator app. The check runs in the
  // browser because a reset link's session is only made here, when the client exchanges the link's code.
  useEffect(() => {
    let live = true;
    const supabase = createClient();
    (async () => {
      const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (data && !data.currentLevel && live) setNoSession(true);
      const needsCode = data?.currentLevel === "aal1" && data.nextLevel === "aal2";
      const id = needsCode ? ((await supabase.auth.mfa.listFactors()).data?.totp?.[0]?.id ?? null) : null;
      if (live) setFactorId(id);
    })().catch(() => {
      if (live) setFactorId(null);
    });
    return () => {
      live = false;
    };
  }, []);

  const handleForgotPassword = async (
    e: React.SubmitEvent<HTMLFormElement>,
  ) => {
    e.preventDefault();
    const supabase = createClient();
    setIsLoading(true);
    setError(null);

    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      // Update this route to redirect to an authenticated route. The user already has an active session.
      router.push("/");
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : "An error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  if (factorId === undefined) return <Skeleton className="h-64" aria-busy="true" />;
  if (noSession) {
    return (
      <div className={cn("flex flex-col gap-6", className)} {...props}>
        <Card>
          <CardHeader>
            <h1 className="text-2xl leading-none font-semibold">This link cannot be used here</h1>
            <CardDescription>
              Open the reset link in the same browser where you asked for it. If you did, it may have expired. Ask for a new link and open it in that browser.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild className="min-h-11 w-full">
              <Link href="/auth/forgot-password">Ask for a new link</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }
  if (factorId) {
    return (
      <div className={cn("flex flex-col gap-6", className)} {...props}>
        <Card>
          <CardHeader>
            <h1 className="text-2xl leading-none font-semibold">Check your code</h1>
            <CardDescription>Your account uses an authenticator app. Enter the 6 digit code to set a new password.</CardDescription>
          </CardHeader>
          <CardContent>
            <VerifyForm factorId={factorId} onVerified={() => setFactorId(null)} />
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card>
        <CardHeader>
          <h1 className="text-2xl leading-none font-semibold">Reset your password</h1>
          <CardDescription>
            Please enter your new password below.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleForgotPassword}>
            <div className="flex flex-col gap-6">
              <div className="grid gap-2">
                <Label htmlFor="password">New password</Label>
                <Input
                  id="password"
                  type="password"
                  placeholder="New password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              {error && <p className="text-sm text-red-500">{error}</p>}
              <Button type="submit" className="min-h-11 w-full" disabled={isLoading}>
                {isLoading ? "Saving..." : "Save new password"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
