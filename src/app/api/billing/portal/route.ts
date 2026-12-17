import { NextResponse, type NextRequest } from "next/server";
import { createPortalSession } from "@/modules/billing/checkout";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";

const headers = { "Cache-Control": "no-store" };

function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  return origin === null || origin === request.nextUrl.origin;
}

/** Opens the Stripe customer portal for the signed-in owner's business. Owner only; no body is read. */
export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers });

  let ctx;
  try {
    ctx = await requireRole(["owner"], request.headers.get("x-tenant-id"));
  } catch (error) {
    // The page that sent this was rendered for another business: nothing is started (no Stripe call).
    if (error instanceof AuthorizationError && error.reason === "stale_tenant") return NextResponse.json({ error: "stale_tenant" }, { status: 409, headers });
    if (error instanceof AuthorizationError) {
      return NextResponse.json(
        { error: error.reason === "unauthenticated" ? "unauthenticated" : "forbidden" },
        { status: error.reason === "unauthenticated" ? 401 : 403, headers },
      );
    }
    return NextResponse.json({ error: "failed" }, { status: 500, headers });
  }

  try {
    const result = await createPortalSession({
      tenantId: ctx.active.tenantId,
      returnUrl: `${request.nextUrl.origin}/billing`,
    });
    if (result.ok) return NextResponse.json({ url: result.url }, { headers });
    const status = result.reason === "no_customer" ? 409 : result.reason === "stripe_error" ? 502 : 503;
    return NextResponse.json({ error: result.reason }, { status, headers });
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500, headers });
  }
}
