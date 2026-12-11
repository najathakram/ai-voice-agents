import "server-only";
import { createClient } from "@supabase/supabase-js";
import { publicEnv } from "@/lib/env.public";
import { createServiceClient } from "@/server/supabase-admin";
import type { SendErrorCode } from "./model";

/**
 * The two ways an invitation email leaves the app, both through Supabase Auth (its mailer, our SMTP, our templates):
 *  - a new address gets an invite (`auth.admin.inviteUserByEmail`, service role);
 *  - an address with a confirmed account gets a sign-in link (`signInWithOtp`, `shouldCreateUser: false`).
 * Contract: docs/contracts/provider-contracts.md section 16. The caller picks one from a fact read in SQL; nothing here
 * decides by looking at an error.
 * A thrown error means the outcome is UNKNOWN (L-027): the caller does not record it as a failure.
 */
export type MailOutcome = { ok: true } | { ok: false; code: SendErrorCode };

export interface InviteMailer {
  inviteNew(email: string, redirectTo: string): Promise<MailOutcome>;
  signInExisting(email: string, redirectTo: string): Promise<MailOutcome>;
}

interface AuthErrorLike {
  status?: number;
  code?: string;
}

/**
 * Maps a Supabase Auth error to the short list the roster can show. Anything not recognised is a plain failure, and a
 * provider limit (429) is deliberately one of them: it must read like every other failure (see `sendStateText`).
 */
export function mailErrorCode(error: AuthErrorLike): SendErrorCode {
  if (error.code === "email_address_invalid" || error.code === "validation_failed") return "invalid_address";
  return "send_failed";
}

class SupabaseInviteMailer implements InviteMailer {
  async inviteNew(email: string, redirectTo: string): Promise<MailOutcome> {
    const { error } = await createServiceClient().auth.admin.inviteUserByEmail(email, { redirectTo });
    // Which call to make was decided from a fact read in SQL. A provider failure is recorded as a send error: the next
    // Resend reads the fact again and takes the other path if the account has appeared in between.
    return error ? { ok: false, code: mailErrorCode(error as AuthErrorLike) } : { ok: true };
  }

  async signInExisting(email: string, redirectTo: string): Promise<MailOutcome> {
    const env = publicEnv();
    // signInWithOtp is a public endpoint: it is called with the publishable key, never the service role.
    const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: redirectTo } });
    return error ? { ok: false, code: mailErrorCode(error as AuthErrorLike) } : { ok: true };
  }
}

let override: InviteMailer | null = null;

export function inviteMailer(): InviteMailer {
  return override ?? new SupabaseInviteMailer();
}

/** Test seam: the integration tests install a fake Auth admin here, and pass null to put the real one back. */
export function setInviteMailerForTests(mailer: InviteMailer | null): void {
  override = mailer;
}
