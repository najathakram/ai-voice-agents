"use client";

import { useCaptcha } from "@/components/auth/captcha";
import { createClient } from "@/lib/supabase/client";
import { AgreementLine } from "@/components/legal/agreement-line";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SIGNUP_HELP_LINE,
  SIGNUP_PASSWORD_HINT,
  SIGNUP_PRICE_LINE,
  SIGNUP_RESENT_TEXT,
  SIGNUP_RESEND_WAIT_SECONDS,
  authAnswer,
  authAnswerText,
  emailProblem,
} from "@/modules/tenancy/signup-copy";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

const LINK = "underline underline-offset-4";

/**
 * Three fields, one email. After a submit the screen always shows the same "Check your email" state, whether or not the
 * address already has an account. The fields are kept on every error and when the person goes back to change the address.
 */
export function SignUpForm() {
  const [businessName, setBusinessName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const captcha = useCaptcha();
  // Both screens put their heading here, so a screen reader hears the new screen when "Check your email" replaces the form and back.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(sent);
  useEffect(() => {
    if (shown.current === sent) return;
    shown.current = sent;
    heading.current?.focus();
  }, [sent]);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const name = businessName.trim();
    if (name.length < 1 || name.length > 200) return setMessage("Enter your business name.");
    const bad = emailProblem(email);
    if (bad) return setMessage(authAnswerText(bad));
    if (captcha.needsToken) return setMessage(authAnswerText("captcha"));
    setBusy(true);
    setMessage("");
    try {
      const { error } = await createClient().auth.signUp({
        email: email.trim(),
        password,
        options: { captchaToken: captcha.token, data: { business_name: name, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone } },
      });
      const answer = authAnswer(error);
      if (answer === "sent") {
        setSent(true);
        setWait(SIGNUP_RESEND_WAIT_SECONDS);
      } else setMessage(authAnswerText(answer));
    } catch {
      setMessage(authAnswerText("offline"));
    }
    captcha.reset();
    setBusy(false);
  }

  async function resend() {
    if (busy || wait > 0) return;
    if (captcha.needsToken) return setMessage(authAnswerText("captcha"));
    setBusy(true);
    setMessage("");
    try {
      const { error } = await createClient().auth.resend({ type: "signup", email: email.trim(), options: { captchaToken: captcha.token } });
      const answer = authAnswer(error);
      // Same as the first send: a limit or a failure on our side reads as sent, so the line never tells which addresses have accounts.
      setMessage(answer === "sent" ? SIGNUP_RESENT_TEXT : authAnswerText(answer));
      if (answer === "sent") setWait(SIGNUP_RESEND_WAIT_SECONDS);
    } catch {
      setMessage(authAnswerText("offline"));
    }
    captcha.reset();
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        {sent ? (
          <>
            <CardHeader>
              <h1 ref={heading} tabIndex={-1} className="text-2xl leading-none font-semibold outline-none">Check your email</h1>
              <CardDescription>
                We sent a link to <span className="font-medium break-all text-foreground">{email.trim()}</span>. Open it to finish creating your account.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" variant="outline" className="min-h-11" disabled={busy || wait > 0} onClick={resend}>
                  {wait > 0 ? `Send again (${wait})` : "Send again"}
                </Button>
                <button type="button" className={`min-h-11 text-sm ${LINK}`} onClick={() => { setSent(false); setMessage(""); }}>
                  Wrong address? Change it
                </button>
              </div>
              {captcha.widget}
              <p role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{message}</p>
              <p className="text-sm text-muted-foreground">{SIGNUP_HELP_LINE}</p>
              <p className="text-sm text-muted-foreground">
                Already have an account, or opened the email on another device?{" "}
                <Link href="/auth/login" className={LINK}>Sign in</Link>
                {" · "}
                <Link href="/auth/forgot-password" className={LINK}>Forgot password</Link>
              </p>
            </CardContent>
          </>
        ) : (
          <>
            <CardHeader>
              <h1 ref={heading} tabIndex={-1} className="text-2xl leading-none font-semibold outline-none">Create your account</h1>
              <CardDescription>Set up your receptionist in a few minutes.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={submit}>
                <div className="flex flex-col gap-6">
                  <div className="grid gap-2">
                    <Label htmlFor="business-name">Business name</Label>
                    <Input id="business-name" autoComplete="organization" required maxLength={200} value={businessName} onChange={(e) => setBusinessName(e.target.value)} />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="email">Email</Label>
                    <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="password">Password</Label>
                    <p id="password-hint" className="text-sm text-muted-foreground">{SIGNUP_PASSWORD_HINT}</p>
                    <div className="flex gap-2">
                      <Input
                        id="password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="new-password"
                        aria-describedby="password-hint"
                        required
                        minLength={12}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                      <Button type="button" variant="outline" className="min-h-11" aria-pressed={showPassword} onClick={() => setShowPassword((v) => !v)}>
                        {showPassword ? "Hide" : "Show"}
                      </Button>
                    </div>
                  </div>
                  {captcha.widget}
                  <p role="status" aria-live="polite" className="min-h-5 text-sm text-destructive">{message}</p>
                  <div className="flex flex-col gap-3">
                    <p className="text-sm">{SIGNUP_PRICE_LINE}</p>
                    <Button type="submit" className="min-h-11 w-full" disabled={busy}>
                      {busy ? "Creating…" : "Get started"}
                    </Button>
                    <AgreementLine />
                  </div>
                </div>
                <div className="mt-4 text-center text-sm">
                  Already have an account?{" "}
                  <Link href="/auth/login" className={LINK}>Sign in</Link>
                </div>
              </form>
            </CardContent>
          </>
        )}
      </Card>
    </div>
  );
}
