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

// Mail scanners open every link in an email, and a link works once. So opening shows this page and only the button uses the link.
// The page is fixed: nothing from the address is written into it. The button comes back when the browser restores the page (Back).
const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Continue | oiee</title></head>
<body onpageshow="document.querySelector('button').disabled=false" style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f7faff;color:#0a1230;font-family:system-ui,sans-serif;line-height:1.5">
<main style="box-sizing:border-box;width:100%;max-width:24rem;padding:1.5rem;background:#fff;border:1px solid #d5deef;border-radius:14px">
<img src="/brand/oiee-logo.svg" alt="oiee" height="28">
<h1 style="font-size:1.5rem;line-height:1.2">Continue to oiee</h1>
<p style="color:#3a446e">You opened a link from an oiee email. Press Continue to go on. If you did not expect the email, you can close this page.</p>
<form method="post" onsubmit="this.querySelector('button').disabled=true">
<button type="submit" style="width:100%;min-height:44px;border:0;border-radius:8px;background:#1c59d8;color:#fff;font:inherit;font-weight:600;cursor:pointer">Continue</button>
</form></main></body></html>`;

/** What the address carries, or null when it is not one of our links. */
function readLink(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const tokenHash = q.get("token_hash");
  const type = q.get("type") as EmailOtpType | null;
  if (!tokenHash || !type || !ALLOWED_TYPES.has(type)) return null;
  // A reset link has one destination; safeRedirectPath refuses /auth/* on purpose.
  const next = type === "recovery" ? "/auth/update-password" : safeRedirectPath(q.get("next"));
  // An invitation email carries the invitation id, so an expired link can offer "Send me a new link" (never an address).
  return { tokenHash, type, next, inv: q.get("inv") };
}

export function GET(request: NextRequest) {
  if (!readLink(request)) redirect("/auth/error?reason=link_missing");
  return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const link = readLink(request);
  if (!link) redirect("/auth/error?reason=link_missing");
  // Another site must not sign a visitor in to an account of its choice.
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== request.nextUrl.origin) redirect("/auth/error?reason=try_again");

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ type: link.type, token_hash: link.tokenHash });
  if (!error) redirect(link.next);
  // Only this code means used or run out. A limit, an outage or no network says nothing about the link.
  if (error.code !== "otp_expired") redirect("/auth/error?reason=try_again");
  if (link.type === "recovery") redirect("/auth/error?reason=reset_invalid");
  // A sign-up confirmation link opened a second time while still signed in: the first open already confirmed this account (a link
  // works once), so go on as the first open did. Invitation links (they carry inv) keep the expired-link offer.
  if (link.type === "email" && !link.inv && (await supabase.auth.getClaims()).data?.claims?.sub) redirect(link.next);
  redirect(`/auth/error?reason=link_invalid${link.inv && UUID_RE.test(link.inv) ? `&inv=${link.inv}` : ""}`);
}
