import "server-only";
import { createServiceClient } from "@/server/supabase-admin";
import { serverEnv } from "@/server/env";
import { inviteMailer } from "./mailer";
import { inviteRedirectTo, parseSendTarget, type SendErrorCode, type SendState } from "./model";

/**
 * The origin used inside the email link. APP_BASE_URL in every hosted environment; local and test runs default to the
 * dev server. Null when a hosted environment forgot to set it: the send is then recorded as "not configured".
 */
export function appBaseUrl(): string | null {
  const env = serverEnv();
  if (env.APP_BASE_URL) return env.APP_BASE_URL.replace(/\/+$/, "");
  return env.APP_ENV === "local" || env.APP_ENV === "test" ? "http://localhost:3000" : null;
}

export type SendResult =
  | { status: "done"; state: SendState; error: SendErrorCode | null }
  | { status: "not_found" | "too_soon" | "payment_required" | "failed" };

/**
 * The one path an invitation email takes (new invitation, Resend, and the expired-link "Send me a new link"):
 *  1. `invitation_send_target_service` claims the send and reads, in SQL, whether the address has a confirmed account;
 *  2. a new address is invited, an existing one gets a sign-in link, both to the invitation's OWN address;
 *  3. the outcome is recorded through `invitation_send_record_service`.
 * `tenantId` is the owner's business (checked in SQL); the public path passes null and can only reach the address
 * already stored on the invitation. A mail call that throws is not recorded: the roster then shows "unknown" (L-027).
 */
export async function sendInvitationEmail(
  invitationId: string,
  opts: { tenantId: string | null; minGapSeconds: number },
): Promise<SendResult> {
  const db = createServiceClient();
  const claim = await db.rpc("invitation_send_target_service", {
    p_invitation_id: invitationId,
    p_tenant_id: opts.tenantId,
    p_min_gap_seconds: opts.minGapSeconds,
  });
  if (claim.error) return { status: "failed" };
  const target = parseSendTarget(claim.data);
  if (!target.ok) return { status: target.code };

  const record = async (error: SendErrorCode | null): Promise<SendResult> => {
    const r = await db.rpc("invitation_send_record_service", { p_invitation_id: invitationId, p_error: error });
    if (r.error) return { status: "done", state: "unknown", error: null };
    return { status: "done", state: error ? "failed" : "sent", error };
  };

  const base = appBaseUrl();
  if (!base) return record("not_configured");

  const redirectTo = inviteRedirectTo(base, invitationId);
  const mailer = inviteMailer();
  try {
    const outcome = target.accountConfirmed
      ? await mailer.signInExisting(target.email, redirectTo)
      : await mailer.inviteNew(target.email, redirectTo);
    return await record(outcome.ok ? null : outcome.code);
  } catch {
    return { status: "done", state: "unknown", error: null };
  }
}
