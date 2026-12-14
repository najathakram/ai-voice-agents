import { connection, NextResponse, type NextRequest } from "next/server";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { createClient } from "@/lib/supabase/server";
import { finishConnect, googleHttp, googleRedirectUri, googleResultHref, STATE_COOKIE, stateCookieOptions, type GoogleOutcome } from "@/modules/scheduling/connect";
import { getConfig } from "@/server/config";
import type { ServerEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * GET /api/integrations/google/callback (S6 B8): where Google sends the person back. Every outcome is a 303 to
 * /settings/scheduling?google=<code> (a plain code, never a token, code or nonce) and the state cookie is cleared on
 * every answer. The decision itself is `finishConnect`; the redirect uri is the fixed one from our configuration, never
 * anything from this request. Nothing here logs.
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;

function done(code: GoogleOutcome): NextResponse {
  const response = new NextResponse(null, { status: 303, headers: { Location: googleResultHref(code), ...NO_STORE } });
  response.cookies.set(STATE_COOKIE, "", { ...stateCookieOptions(), maxAge: 0 });
  return response;
}

export async function GET(request: NextRequest) {
  // Per request, never at build time. It sits outside the try: the catch below answers every failure, so it would also
  // swallow the signal Next uses to mark a route dynamic, and the build would save a static answer (L-065).
  await connection();
  try {
    // A malformed APP_BASE_URL fails the environment check (the error names the variable only): that is "not set up", not a Google failure.
    let env: ServerEnv;
    try {
      env = await getConfig();
    } catch (e) {
      if (e instanceof Error && e.message.includes("APP_BASE_URL")) return done("not_set_up");
      throw e;
    }
    const config = googleConfigFrom(env);
    const redirectUri = googleRedirectUri(env.APP_BASE_URL);
    if (!config || !redirectUri) return done("not_set_up");

    // The signed-in user of this request, from the verified session (never from a parameter).
    const { data } = await (await createClient()).auth.getClaims();
    const sub = data?.claims?.sub;
    const q = request.nextUrl.searchParams;

    const outcome = await finishConnect(
      { service: createServiceClient(), config, redirectUri, http: googleHttp() },
      {
        cookie: request.cookies.get(STATE_COOKIE)?.value,
        state: q.get("state"),
        code: q.get("code"),
        googleError: q.get("error"),
        userId: typeof sub === "string" ? sub : null,
      },
    );
    return done(outcome);
  } catch {
    return done("google_failed");
  }
}
