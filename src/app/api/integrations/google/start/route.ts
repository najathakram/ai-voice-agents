import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { buildAuthorizationUrl } from "@/integrations/google/oauth";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { beginConnect, googleRedirectUri, googleResultHref, newNonce, STATE_COOKIE, stateCookieOptions, type GoogleOutcome } from "@/modules/scheduling/connect";
import { requireRole } from "@/modules/tenancy/context";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * POST /api/integrations/google/start (S6 B8): an owner presses Connect on the Scheduling settings page. The form names
 * the person (`staffId`); the business is the owner's active one, never taken from the form. A person who is not in this
 * business answers 404 and leaves no state row. The answer is a 303 to Google, with the nonce in the `oiee_google_state`
 * cookie (HttpOnly, Secure, SameSite=Lax, scoped to /api/integrations/google). Our own redirects carry no host from the
 * request. Nothing here logs.
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;

function go(location: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: location, ...NO_STORE } });
}
const result = (code: GoogleOutcome) => go(googleResultHref(code));

export async function POST(request: NextRequest) {
  try {
    const env = serverEnv();
    // A form post from another site carries its own Origin: refuse it (the session cookie is SameSite=Lax as well).
    const origin = request.headers.get("origin");
    if (origin && env.APP_BASE_URL && origin !== new URL(env.APP_BASE_URL).origin) return result("refused");

    let ctx;
    try {
      ctx = await requireRole(["owner"]);
    } catch {
      return result("refused");
    }

    const config = googleConfigFrom(env);
    const redirectUri = googleRedirectUri(env.APP_BASE_URL);
    if (!config || !redirectUri) return result("not_set_up");

    const form = await request.formData().catch(() => null);
    const staffId = z.uuid().safeParse(form?.get("staffId"));
    if (!staffId.success) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });

    const nonce = newNonce();
    const made = await beginConnect(createServiceClient(), { tenantId: ctx.active.tenantId, staffId: staffId.data, userId: ctx.userId, nonce });
    if (made === "not_found") return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    if (made === "forbidden") return result("refused");
    if (made !== "ok") return result("save_failed");

    const response = go(buildAuthorizationUrl(config, { redirectUri, state: nonce }));
    response.cookies.set(STATE_COOKIE, nonce, stateCookieOptions());
    return response;
  } catch {
    return result("google_failed");
  }
}
