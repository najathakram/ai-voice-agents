import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { signInPathFor } from "@/lib/safe-redirect";
import { activeTenantCookie, parseSignupAnswer } from "@/modules/tenancy/model";

/**
 * Where the sign-up email link lands (and where a signed-in person with no business is sent). No screen of its own: the
 * database function `signup_create_business` decides (verified email, no other owner row, no open invitation) and makes
 * the business once, however often this is opened. Not `requireRole`: a new business has no page stamp yet.
 */
export async function GET() {
  await connection();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect(signInPathFor("/welcome"));

  const { data: answer, error } = await supabase.rpc("signup_create_business");
  const result = error ? { kind: "refused" as const } : parseSignupAnswer(answer);
  if (result.kind === "invited") redirect("/join");
  if (result.kind === "refused") redirect("/auth/error?reason=no_membership");

  // Only a preference: chooseActiveMembership checks it against the person's memberships on every read.
  const c = activeTenantCookie(result.tenantId);
  (await cookies()).set(c.name, c.value, c.options);
  redirect("/setup");
}
