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
import {
  RESET_SENT_TEXT,
  SIGNUP_HELP_LINE,
  SIGNUP_RESENT_TEXT,
  SIGNUP_RESEND_WAIT_SECONDS,
  authAnswer,
  authAnswerText,
  emailProblem,
  type AuthAnswer,
} from "@/modules/tenancy/signup-copy";
import Link from "next/link";
import { useEffect, useState } from "react";

export function ForgotPasswordForm({
  className,
  ...props
}: React.ComponentPropsWithoutRef<"div">) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [note, setNote] = useState("");
  const [wait, setWait] = useState(0);
  const captcha = useCaptcha();

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  /** One reset request. The provider's own message is never shown: what is on screen must not depend on the address. */
  async function send(): Promise<AuthAnswer> {
    if (captcha.needsToken) return "captcha";
    try {
      // The url which will be included in the email. This URL needs to be configured in your redirect URLs in the Supabase dashboard at https://supabase.com/dashboard/project/_/auth/url-configuration
      const { error } = await createClient().auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/auth/update-password`,
        captchaToken: captcha.token,
      });
      return authAnswer(error);
    } catch {
      return "offline";
    } finally {
      captcha.reset();
    }
  }

  const handleForgotPassword = async (
    e: React.SubmitEvent<HTMLFormElement>,
  ) => {
    e.preventDefault();
    const bad = emailProblem(email);
    if (bad) return setError(authAnswerText(bad));
    setIsLoading(true);
    setError(null);
    const answer = await send();
    if (answer === "sent") {
      setSuccess(true);
      setWait(SIGNUP_RESEND_WAIT_SECONDS);
    } else setError(authAnswerText(answer));
    setIsLoading(false);
  };

  async function resend() {
    if (isLoading || wait > 0) return;
    setIsLoading(true);
    setNote("");
    const answer = await send();
    setNote(answer === "sent" ? SIGNUP_RESENT_TEXT : authAnswerText(answer));
    if (answer === "sent") setWait(SIGNUP_RESEND_WAIT_SECONDS);
    setIsLoading(false);
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      {success ? (
        <Card>
          <CardHeader>
            <h1 className="text-2xl leading-none font-semibold">Check your email</h1>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">{RESET_SENT_TEXT}</p>
            <p className="text-sm text-muted-foreground">{SIGNUP_HELP_LINE}</p>
            {captcha.widget}
            <div>
              <Button type="button" variant="outline" className="min-h-11" disabled={isLoading || wait > 0} onClick={resend}>
                {wait > 0 ? `Send again (${wait})` : "Send again"}
              </Button>
            </div>
            <p role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{note}</p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <h1 className="text-2xl leading-none font-semibold">Reset your password</h1>
            <CardDescription>
              Type in your email and we&apos;ll send you a link to reset your
              password
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleForgotPassword}>
              <div className="flex flex-col gap-6">
                <div className="grid gap-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="m@example.com"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                {captcha.widget}
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                <Button type="submit" className="min-h-11 w-full" disabled={isLoading}>
                  {isLoading ? "Sending..." : "Send reset email"}
                </Button>
              </div>
              <div className="mt-4 text-center text-sm">
                Already have an account?{" "}
                <Link
                  href="/auth/login"
                  className="underline underline-offset-4"
                >
                  Login
                </Link>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
