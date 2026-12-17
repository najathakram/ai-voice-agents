"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SIGNED_OUT_MESSAGE } from "@/components/session/signed-out-notice";
import { formatPhone } from "@/lib/format";
import { sessionEnded } from "@/lib/session";
import { confirmPhone, setTextAlerts, startPhoneVerify } from "@/modules/notifications/actions";
import {
  EMAIL_FALLBACK_LINE,
  failureText,
  resendSecondsLeft,
  senderLabel,
  textsReady,
  verifyConfirmError,
  verifyStartError,
} from "@/modules/notifications/present";
import type { MemberPhone } from "@/modules/notifications/queries";
import type { Notice } from "./use-notice";
import { Toggle } from "./toggle";

type Step = "idle" | "phone" | "code";

/** A code lives 10 minutes, so when it was sent can be worked out from when it expires. */
function sentAtFrom(phone: MemberPhone | null): number | null {
  if (!phone || phone.state !== "unverified" || !phone.codeExpiresAt) return null;
  const expires = Date.parse(phone.codeExpiresAt);
  return Number.isNaN(expires) || expires < Date.now() ? null : expires - 10 * 60_000;
}

/**
 * "Text me about urgent calls": one switch. Turning it on asks for a mobile number, texts a 6 digit code and checks it
 * (one step, once, and it proves the line takes texts). A new code can be asked for after 30 seconds. While the sender
 * is not ready the switch is off and disabled, and the line beside it says why. Nothing here names a carrier program.
 */
export function TextAlerts({
  isLead,
  senderState,
  phone,
  smsOn,
  notify,
}: {
  isLead: boolean;
  senderState: string;
  phone: MemberPhone | null;
  /** The saved text switch for urgent calls. */
  smsOn: boolean;
  notify: Notice;
}) {
  const router = useRouter();
  const tenantId = useTenantStamp();
  const verified = phone?.state === "verified";
  const [on, setOn] = useState(smsOn && verified);
  const [step, setStep] = useState<Step>(sentAtFrom(phone) !== null ? "code" : "idle");
  const [number, setNumber] = useState(phone?.state === "unverified" ? phone.phoneE164 : "");
  const [code, setCode] = useState("");
  const [sentAt, setSentAt] = useState<number | null>(sentAtFrom(phone));
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(phone?.state === "stopped" ? verifyStartError("stopped") : null);
  const [busy, setBusy] = useState(false);
  const [shownPhone, setShownPhone] = useState<string | null>(verified ? phone!.phoneE164 : null);
  const numberRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const ready = textsReady(senderState);

  // One tick per second only while a code is waiting, to count down the resend wait.
  useEffect(() => {
    if (step !== "code") return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [step]);

  const wait = resendSecondsLeft(sentAt, now);

  async function flip(next: boolean) {
    setError(null);
    if (next && !shownPhone) {
      setStep("phone");
      queueMicrotask(() => numberRef.current?.focus());
      return;
    }
    await save(next);
  }

  async function save(next: boolean) {
    setBusy(true);
    const r = await setTextAlerts({ tenantId, on: next }).catch(() => ({ ok: false as const, code: "failed" as const }));
    setBusy(false);
    if (!r.ok) {
      notify(failureText(r.code), { failure: true });
      return;
    }
    setOn(next);
    setStep("idle");
    router.refresh();
    notify(next ? "Text alerts are on." : "Text alerts are off.", {
      undo: async () => {
        const back = await setTextAlerts({ tenantId, on: !next });
        if (back.ok) setOn(!next);
        return back.ok;
      },
    });
  }

  async function sendCode() {
    setError(null);
    setBusy(true);
    const r = await startPhoneVerify({ tenantId, phone: number }).catch(() => ({ ok: false as const, code: "failed" as const }));
    setBusy(false);
    if (!r.ok) {
      // "Sent a moment ago" keeps the code box open: the earlier code still works.
      if (r.code === "too_soon" && step === "code") setSentAt(Date.now());
      setError((await sessionEnded()) ? SIGNED_OUT_MESSAGE : verifyStartError(r.code));
      return;
    }
    // The database now holds the new number as unverified: the screen says the same, so no one thinks the old phone still gets texts.
    setShownPhone(null);
    setOn(false);
    setSentAt(Date.now());
    setNow(Date.now());
    router.refresh();
    setCode("");
    setStep("code");
    queueMicrotask(() => codeRef.current?.focus());
  }

  async function checkCode() {
    setError(null);
    setBusy(true);
    const r = await confirmPhone({ tenantId, code }).catch(() => ({ ok: false as const, code: "failed" as const, triesLeft: undefined }));
    if (!r.ok) {
      setBusy(false);
      setError((await sessionEnded()) ? SIGNED_OUT_MESSAGE : verifyConfirmError(r.code, r.triesLeft));
      return;
    }
    setShownPhone(number || shownPhone);
    setBusy(false);
    await save(true);
  }

  function cancel() {
    setStep("idle");
    setError(null);
    setCode("");
    router.refresh();
  }

  if (!isLead) {
    return <p className="text-sm text-muted-foreground">Text alerts are for owners and managers.</p>;
  }

  const reasonId = "text-alerts-reason";
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="text-alerts">
      <div className="flex min-h-11 items-center justify-between gap-4">
        <Label id="text-alerts-label" className="text-sm font-medium">
          Text me about urgent calls
        </Label>
        <Toggle
          aria-labelledby="text-alerts-label"
          describedBy={reasonId}
          checked={on}
          disabled={!ready || busy}
          onCheckedChange={(next) => void flip(next)}
        />
      </div>
      <p id={reasonId} className="text-sm text-muted-foreground" data-testid="sender-status">
        {senderLabel(senderState)}
      </p>
      <p className="text-sm text-muted-foreground">{EMAIL_FALLBACK_LINE}</p>
      {ready && shownPhone && step === "idle" && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm">
          <span>
            Texts go to <span className="tabular font-medium">{formatPhone(shownPhone)}</span>
          </span>
          <Button
            type="button"
            variant="link"
            className="min-h-11 px-0"
            onClick={() => {
              setNumber("");
              setStep("phone");
              queueMicrotask(() => numberRef.current?.focus());
            }}
          >
            Change number
          </Button>
        </p>
      )}

      {ready && step === "phone" && (
        <form
          className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void sendCode();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="text-phone">Mobile number for texts</Label>
            <Input
              ref={numberRef}
              id="text-phone"
              name="phone"
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder="(555) 010-0123"
              className="h-11 sm:max-w-xs"
              aria-describedby={error ? "text-alerts-error" : undefined}
            />
            <p className="text-sm text-muted-foreground">We text you a 6 digit code to check that this number gets texts.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={busy || number.trim() === ""}>
              Send code
            </Button>
            <Button type="button" variant="ghost" className="min-h-11" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {ready && step === "code" && (
        <form
          className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void checkCode();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="text-code">6 digit code</Label>
            <p className="text-sm text-muted-foreground">Texts stay off until you enter the code.</p>
            <Input
              ref={codeRef}
              id="text-code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className="tabular h-11 sm:max-w-40"
              aria-describedby={error ? "text-alerts-error" : undefined}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" className="min-h-11" disabled={busy || code.length !== 6}>
              Check code
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy || wait > 0} onClick={() => void sendCode()}>
              Send a new code
            </Button>
            <Button type="button" variant="ghost" className="min-h-11" onClick={cancel}>
              Cancel
            </Button>
          </div>
          <p className="text-sm text-muted-foreground" data-testid="resend-wait">
            {wait > 0
              ? `You can ask for a new code in ${wait} ${wait === 1 ? "second" : "seconds"}.`
              : `Did not get it? Ask for a new one. Codes work for 10 minutes. If the number cannot get texts, use a mobile number.`}
          </p>
        </form>
      )}

      {error && (
        <p id="text-alerts-error" role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
