import { createClient } from "@/lib/supabase/server";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { UUID_RE } from "@/modules/team/model";
import { type EmailOtpType } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { type NextRequest } from "next/server";

const ALLOWED_TYPES: ReadonlySet<EmailOtpType> = new Set([
  "invite",
  "recovery",
  "email",
  "email_change",
  "magiclink",
]);

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const rawType = searchParams.get("type");
  const next = safeRedirectPath(searchParams.get("next"));
  // An invitation email carries the invitation id, so an expired link can offer "Send me a new link" (never an address).
  const inv = searchParams.get("inv");

  if (tokenHash && rawType && ALLOWED_TYPES.has(rawType as EmailOtpType)) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({
      type: rawType as EmailOtpType,
      token_hash: tokenHash,
    });
    if (!error) redirect(next);
    // A sign-up confirmation link opened a second time while still signed in: the first open already confirmed this account (a link
    // works once), so go on as the first open did. Invitation links (they carry inv) keep the expired-link offer.
    if (rawType === "email" && !inv && (await supabase.auth.getClaims()).data?.claims?.sub) redirect(next);
    redirect(`/auth/error?reason=link_invalid${inv && UUID_RE.test(inv) ? `&inv=${inv}` : ""}`);
  }

  redirect("/auth/error?reason=link_missing");
}
