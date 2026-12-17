import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createCheckoutSession, type CheckoutRefusal } from "@/modules/billing/checkout";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";

const headers = { "Cache-Control": "no-store" };
const Body = z.object({ restart: z.boolean().optional() }).strict();

/** Plain, generic answers: the reason names a state, never a Stripe or database message. */
const STATUS: Record<CheckoutRefusal, number> = {
  not_configured: 503,
  plan_unavailable: 503,
  prices_missing: 503,
  price_mismatch: 409,
  already_subscribed: 409,
  session_open: 409,
  stripe_error: 502,
};

/** A browser form from another site must not start a checkout with the owner's cookie. */
function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  return origin === null || origin === request.nextUrl.origin;
}

/** Starts Stripe Checkout for the signed-in owner's business. Owner only; the tenant is never read from the body. */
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

  let body: z.infer<typeof Body> = {};
  const text = await request.text();
  if (text.length > 0) {
    try {
      body = Body.parse(JSON.parse(text));
    } catch {
      return NextResponse.json({ error: "invalid_request" }, { status: 400, headers });
    }
  }

  try {
    const origin = request.nextUrl.origin;
    const result = await createCheckoutSession({
      tenantId: ctx.active.tenantId,
      tenantName: ctx.active.tenant.name,
      successUrl: `${origin}/billing?checkout=success`,
      cancelUrl: `${origin}/billing?checkout=canceled`,
      restart: body.restart,
    });
    if (result.ok) return NextResponse.json({ url: result.url }, { headers });
    if (result.reason === "session_open") {
      return NextResponse.json({ error: result.reason, resumeUrl: result.resumeUrl }, { status: 409, headers });
    }
    return NextResponse.json({ error: result.reason }, { status: STATUS[result.reason], headers });
  } catch {
    return NextResponse.json({ error: "failed" }, { status: 500, headers });
  }
}
