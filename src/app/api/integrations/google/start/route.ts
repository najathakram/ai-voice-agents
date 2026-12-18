import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { buildAuthorizationUrl } from "@/integrations/google/oauth";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { beginConnect, googleRedirectUri, googleResultHref, newNonce, personGoneHtml, startRequestGate, STATE_COOKIE, stateCookieOptions, type GoogleOutcome } from "@/modules/scheduling/connect";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { getConfig } from "@/server/config";
import type { ServerEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * POST /api/integrations/google/start (S6 B8): an owner presses Connect on the Scheduling settings page. The form names
 * the person (`staffId`); the business is the owner's active one, never taken from the form. A person who is not in this
 * business answers 404 (a small plain page with a link back, never JSON) and leaves no state row. The answer is a 303 to
 * Google, with the nonce in the `__Secure-oiee_google_state` cookie (HttpOnly, Secure, SameSite=Lax, scoped to
 * /api/integrations/google). The post must come from the usual address: its Origin is APP_BASE_URL's, or, with no Origin,
 * the browser says Sec-Fetch-Site: same-origin (`startRequestGate`). Our own redirects carry no host from the request.
 * The form also carries the business its page was rendered for (`tenantId`, the Q76 stamp): a tab left on another
 * business answers `stale_tenant` (a 303 with the usual sentence) before anything is read or written. Nothing here logs.
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;

function go(location: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: location, ...NO_STORE } });
}
const result = (code: GoogleOutcome) => go(googleResultHref(code));

/** 404 for a person who is not in this business: plain HTML with a way back, never JSON. */
function personGone(): NextResponse {
  return new NextResponse(personGoneHtml(), { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE } });
}

export async function POST(request: NextRequest) {
  try {
    // A malformed APP_BASE_URL fails the environment check (the error names the variable only): that is "not set up", not a Google failure.
    let env: ServerEnv;
    try {
      env = await getConfig();
    } catch (e) {
      if (e instanceof Error && e.message.includes("APP_BASE_URL")) return result("not_set_up");
      throw e;
    }
    // The post must come from our usual address (the session cookie is SameSite=Lax as well). A bad APP_BASE_URL is not_set_up.
    const gate = startRequestGate({ origin: request.headers.get("origin"), secFetchSite: request.headers.get("sec-fetch-site"), appBaseUrl: env.APP_BASE_URL });
    if (gate !== "ok") return result(gate);

    const form = await request.formData().catch(() => null);
    const stamp = form?.get("tenantId");
    let ctx;
    try {
      ctx = await requireRole(["owner"], typeof stamp === "string" ? stamp : null);
    } catch (e) {
      return result(e instanceof AuthorizationError && e.reason === "stale_tenant" ? "stale_tenant" : "refused");
    }

    const config = googleConfigFrom(env);
    const redirectUri = googleRedirectUri(env.APP_BASE_URL);
    if (!config || !redirectUri) return result("not_set_up");

    const staffId = z.uuid().safeParse(form?.get("staffId"));
    if (!staffId.success) return personGone();

    const nonce = newNonce();
    const made = await beginConnect(createServiceClient(), { tenantId: ctx.active.tenantId, staffId: staffId.data, userId: ctx.userId, nonce });
    if (made === "not_found") return personGone();
    if (made === "forbidden") return result("refused");
    if (made !== "ok") return result("save_failed");

    const response = go(buildAuthorizationUrl(config, { redirectUri, state: nonce }));
    response.cookies.set(STATE_COOKIE, nonce, stateCookieOptions());
    return response;
  } catch {
    return result("google_failed");
  }
}
