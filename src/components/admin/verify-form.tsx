"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";

/**
 * The code check: the 6 digit code from the authenticator app, verified by Supabase Auth, which raises the session to aal2.
 * Then it calls `onVerified` (the password reset page shows its password form) or, by default, opens the console.
 */
export function VerifyForm({ factorId, onVerified }: { factorId: string; onVerified?: () => void }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    if (!/^\d{6}$/.test(code)) {
      setMessage("Enter the 6 digit code from your authenticator app.");
      input.current?.focus();
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { error } = await createClient().auth.mfa.challengeAndVerify({ factorId, code });
      if (error) {
        setMessage("That code is not right. Use the newest code in your authenticator app.");
        setCode("");
        input.current?.focus();
        return;
      }
      if (onVerified) return onVerified();
      router.replace("/admin");
      router.refresh();
    } catch {
      setMessage("The code could not be checked. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="grid gap-2">
        <Label htmlFor="admin-code">Code from your authenticator app</Label>
        <Input
          id="admin-code"
          ref={input}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          aria-describedby="admin-code-status"
          className="h-11 text-base tracking-widest"
        />
      </div>
      <p id="admin-code-status" role="status" className="min-h-5 text-sm text-destructive">
        {message}
      </p>
      <Button type="submit" className="min-h-11" disabled={busy}>
        {busy ? "Checking…" : "Check code"}
      </Button>
    </form>
  );
}
