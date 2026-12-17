"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useState } from "react";
import { SIGNED_OUT_MESSAGE } from "@/components/session/signed-out-notice";
import { Button } from "@/components/ui/button";
import { sessionEnded } from "@/lib/session";
import {
  CHECKOUT_OPENING_TEXT,
  CHECKOUT_RESUME_TEXT,
  NOT_CONNECTED_REASON,
  PORTAL_OPENING_TEXT,
  billingActionError,
} from "@/modules/billing/copy";
import type { BillingState } from "@/modules/billing/types";

type Which = "checkout" | "portal";

/**
 * The two billing buttons. "Subscribe" posts to /api/billing/checkout and "Manage billing" to /api/billing/portal, then goes
 * to the Stripe page they return. Both are owner-only routes; this page is owner-only too, so there is never a button that
 * refuses. When billing is not connected the button stays visible, disabled, with the reason written next to it. One
 * always-mounted status region carries every message (L-015).
 */
export function BillingActions({
  state,
  connected,
  hasCustomer,
  canSubscribe,
}: {
  state: BillingState;
  connected: boolean;
  hasCustomer: boolean;
  canSubscribe: boolean;
}) {
  const tenantId = useTenantStamp();
  const [busy, setBusy] = useState<Which | null>(null);
  const [message, setMessage] = useState("");
  const [resumeUrl, setResumeUrl] = useState<string | null>(null);

  // A business with no plan, or whose plan has finished, can subscribe (canSubscribe comes from the page). Anyone with a Stripe
  // customer can open the portal.
  const canManage = state !== "none" && hasCustomer;

  async function post(which: Which, body?: Record<string, unknown>) {
    setBusy(which);
    setResumeUrl(null);
    setMessage(which === "checkout" ? CHECKOUT_OPENING_TEXT : PORTAL_OPENING_TEXT);
    try {
      const res = await fetch(which === "checkout" ? "/api/billing/checkout" : "/api/billing/portal", {
        method: "POST",
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), "x-tenant-id": tenantId },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as { url?: string; error?: string; resumeUrl?: string | null };
      if (res.ok && typeof json.url === "string") {
        window.location.assign(json.url);
        return; // the page is leaving: keep the button disabled and the message up
      }
      if (json.error === "session_open") {
        setMessage(CHECKOUT_RESUME_TEXT);
        setResumeUrl(typeof json.resumeUrl === "string" ? json.resumeUrl : null);
      } else {
        setMessage((await sessionEnded()) ? SIGNED_OUT_MESSAGE : billingActionError(json.error ?? null));
      }
    } catch {
      setMessage((await sessionEnded()) ? SIGNED_OUT_MESSAGE : billingActionError(null));
    }
    setBusy(null);
  }

  const disabledReason = !connected ? NOT_CONNECTED_REASON : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {canSubscribe && (
          <Button
            type="button"
            className="min-h-11"
            disabled={busy !== null || !connected}
            aria-describedby={disabledReason ? "billing-disabled-reason" : undefined}
            onClick={() => post("checkout", {})}
          >
            Subscribe
          </Button>
        )}
        {canManage && (
          <Button
            type="button"
            variant={state === "grace" || state === "lapsed" || state === "incomplete" ? "default" : "outline"}
            className="min-h-11"
            disabled={busy !== null || !connected}
            aria-describedby={disabledReason ? "billing-disabled-reason" : undefined}
            onClick={() => post("portal")}
          >
            Manage billing
          </Button>
        )}
        {resumeUrl && (
          <>
            <Button asChild variant="outline" className="min-h-11">
              <a href={resumeUrl}>Continue checkout</a>
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => post("checkout", { restart: true })}>
              Start again
            </Button>
          </>
        )}
      </div>
      {disabledReason && (canSubscribe || canManage) && (
        <p id="billing-disabled-reason" className="text-sm text-muted-foreground">
          {disabledReason}
        </p>
      )}
      <div role="status" aria-live="polite" data-testid="billing-status" className="min-h-5 text-sm text-muted-foreground">
        {message}
      </div>
    </div>
  );
}
