"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";

type Phase =
  | { kind: "loading" }
  | { kind: "idle" }
  | { kind: "error" }
  | { kind: "enrolled" }
  | { kind: "enrolling"; factorId: string; qr: string; secret: string };

/**
 * Authenticator app set up for the signed-in person (any role). Enrol creates an unverified factor; it counts only after
 * a code is verified. Nothing from the enrolment answer (QR image, key) is stored or logged; it lives in this component.
 */
export function SecurityForm() {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    // Not knowing whether a factor exists must never offer to set up another one.
    const loadFailed = () => {
      setPhase({ kind: "error" });
      setMessage("Your security settings could not be loaded. Reload the page to try again.");
      setFailed(true);
    };
    createClient()
      .auth.mfa.listFactors()
      .then(({ data, error }) => {
        if (!live) return;
        if (error) return loadFailed();
        setPhase({ kind: (data?.totp?.length ?? 0) > 0 ? "enrolled" : "idle" });
      })
      .catch(() => {
        if (live) loadFailed();
      });
    return () => {
      live = false;
    };
  }, []);

  function say(text: string, isFailure = false) {
    setMessage(text);
    setFailed(isFailure);
  }

  async function start() {
    if (busy) return;
    setBusy(true);
    say("");
    try {
      const supabase = createClient();
      // A half finished enrolment from an earlier visit would block a new one with the same name: clear it first.
      const existing = await supabase.auth.mfa.listFactors();
      for (const f of existing.data?.all ?? []) {
        if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `oiee ${Date.now()}`, issuer: "oiee" });
      if (error || !data) {
        say("Setup could not start. Try again.", true);
        return;
      }
      const qr = data.totp.qr_code.startsWith("data:") ? data.totp.qr_code : `data:image/svg+xml;utf-8,${data.totp.qr_code}`;
      setPhase({ kind: "enrolling", factorId: data.id, qr, secret: data.totp.secret });
      setCode("");
    } catch {
      say("Setup could not start. Try again.", true);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || phase.kind !== "enrolling") return;
    if (!/^\d{6}$/.test(code)) {
      say("Enter the 6 digit code from your authenticator app.", true);
      codeInput.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const { error } = await createClient().auth.mfa.challengeAndVerify({ factorId: phase.factorId, code });
      if (error) {
        say("That code is not right. Use the newest code in your authenticator app.", true);
        setCode("");
        codeInput.current?.focus();
        return;
      }
      setPhase({ kind: "enrolled" });
      say("Your authenticator app is set up.");
    } catch {
      say("The code could not be checked. Try again.", true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {phase.kind === "loading" && <p className="text-sm text-muted-foreground">Loading…</p>}
      {phase.kind === "enrolled" && <p className="text-sm">An authenticator app is set up for your account.</p>}
      {phase.kind === "idle" && (
        <>
          <p className="text-sm text-muted-foreground">Use an authenticator app to get a 6 digit code. You will scan a picture once, then enter a code to finish.</p>
          <Button type="button" className="min-h-11 self-start" disabled={busy} onClick={start}>
            Set up authenticator app
          </Button>
        </>
      )}
      {phase.kind === "enrolling" && (
        <form onSubmit={verify} className="flex flex-col gap-4" noValidate>
          <p className="text-sm">Open your authenticator app and scan this picture.</p>
          {/* A data URL made by Supabase Auth for this one factor; next/image cannot optimise it and should not. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={phase.qr} alt="Code to scan with your authenticator app" width={192} height={192} className="size-48 rounded-md border bg-white p-2" />
          <p className="text-sm">
            Cannot scan it? Enter this key in the app: <span className="font-mono break-all select-all">{phase.secret}</span>
          </p>
          <div className="grid gap-2">
            <Label htmlFor="security-code">Then enter the 6 digit code it shows</Label>
            <Input
              id="security-code"
              ref={codeInput}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className="h-11 max-w-48 text-base tracking-widest"
            />
          </div>
          <Button type="submit" className="min-h-11 self-start" disabled={busy}>
            {busy ? "Checking…" : "Finish setup"}
          </Button>
        </form>
      )}
      <p role="status" className={failed ? "min-h-5 text-sm text-destructive" : "min-h-5 text-sm"}>
        {message}
      </p>
    </div>
  );
}
