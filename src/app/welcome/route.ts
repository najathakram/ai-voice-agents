import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { signInPathFor } from "@/lib/safe-redirect";
import { SIGNUP_OPEN } from "@/lib/site";
import { createServiceClient } from "@/server/supabase-admin";
import { activeTenantCookie, parseSignupAnswer } from "@/modules/tenancy/model";

/**
 * Where the sign-up email link lands (and where a signed-in person with no business is sent). No screen of its own: the
 * database function `signup_create_business` decides (verified email, no other owner row, no open invitation) and makes
 * the business once, however often this is opened. Not `requireRole`: a new business has no page stamp yet.
 * Sign-up closed (SITE_SIGNUP_OPEN off): no ticket is written, so the function makes no business. An invited person, an
 * existing owner and a replay are answered before that check and work as before. The ticket is the gate, not this route,
 * because the function is also callable straight through the Data API by any signed-in user.
 */
export async function GET() {
  await connection();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const sub = data?.claims?.sub;
  if (!sub) redirect(signInPathFor("/welcome"));

  if (SIGNUP_OPEN) {
    const { error: ticketError } = await createServiceClient().rpc("signup_allow_service", { p_user_id: sub });
    if (ticketError) redirect("/auth/error?reason=no_membership");
  }
  const { data: answer, error } = await supabase.rpc("signup_create_business");
  const result = error ? { kind: "refused" as const } : parseSignupAnswer(answer);
  if (result.kind === "invited") redirect("/join");
  if (result.kind === "refused") redirect("/auth/error?reason=no_membership");

  // The answer also covers a replay for a business that is now suspended or whose membership is switched off. Read the
  // membership as the person (RLS hides a suspended business) so those people get the no-access page, not a /setup loop.
  const { data: rows, error: readError } = await supabase
    .from("memberships")
    .select("tenant_id, tenants!inner(status)")
    .eq("tenant_id", result.tenantId)
    .eq("user_id", sub)
    .eq("active", true);
  const usable = (rows ?? []).some((r) => {
    const t = Array.isArray(r.tenants) ? r.tenants[0] : r.tenants;
    return t && t.status !== "suspended";
  });
  if (readError || !usable) redirect("/auth/error?reason=no_membership");

  // Only a preference: chooseActiveMembership checks it against the person's memberships on every read.
  const c = activeTenantCookie(result.tenantId);
  (await cookies()).set(c.name, c.value, c.options);
  redirect("/setup");
}
