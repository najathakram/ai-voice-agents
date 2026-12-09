import { createClient } from "@/lib/supabase/server";
import { safeRedirectPath } from "@/lib/safe-redirect";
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

  if (tokenHash && rawType && ALLOWED_TYPES.has(rawType as EmailOtpType)) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({
      type: rawType as EmailOtpType,
      token_hash: tokenHash,
    });
    if (!error) redirect(next);
    redirect("/auth/error?reason=link_invalid");
  }

  redirect("/auth/error?reason=link_missing");
}
