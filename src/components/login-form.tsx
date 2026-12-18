"use client";

import { cn } from "@/lib/utils";
import { useCaptcha } from "@/components/auth/captcha";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { authAnswerText, loginErrorText } from "@/modules/tenancy/signup-copy";
import { useState } from "react";

export function LoginForm({
  className,
  signUpOpen,
  ...props
}: React.ComponentPropsWithoutRef<"div"> & { signUpOpen: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const captcha = useCaptcha();
  const router = useRouter();
  const searchParams = useSearchParams();

  const handleLogin = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (captcha.needsToken) return setError(authAnswerText("captcha"));
    const supabase = createClient();
    setIsLoading(true);
    setError(null);

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
        options: { captchaToken: captcha.token },
      });
      if (error) throw error;
      // Back to the page they were going to; anything that is not a same-site path lands on Today.
      router.push(safeRedirectPath(searchParams.get("next")));
    } catch (error: unknown) {
      setError(loginErrorText(error));
    } finally {
      captcha.reset();
      setIsLoading(false);
    }
  };

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card>
        <CardHeader>
          <h1 className="text-2xl leading-none font-semibold">Sign in</h1>
          <CardDescription>
            Use the email your invitation was sent to.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin}>
            <div className="flex flex-col gap-6">
              <div className="grid gap-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <div className="flex items-center">
                  <Label htmlFor="password">Password</Label>
                  <Link
                    href="/auth/forgot-password"
                    className="ml-auto inline-block text-sm underline-offset-4 hover:underline"
                  >
                    Forgot your password?
                  </Link>
                </div>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              {captcha.widget}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" className="min-h-11 w-full" disabled={isLoading}>
                {isLoading ? "Signing in…" : "Sign in"}
              </Button>
            </div>
            {signUpOpen && (
              <div className="mt-4 text-center text-sm">
                New to oiee?{" "}
                <Link href="/auth/sign-up" className="underline underline-offset-4">
                  Create an account
                </Link>
              </div>
            )}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
