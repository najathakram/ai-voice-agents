import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env.public";
import { GATE_NOT_FOUND_PATH, gateFor, isPublicPath, type Gate } from "@/lib/route-access";
import { signInPathFor } from "@/lib/safe-redirect";
import { parseAccess } from "@/modules/platform/model";
import { ACTIVE_TENANT_COOKIE, chooseActiveMembership, roleAllows, type MemberRole, type MembershipRow } from "@/modules/tenancy/model";

type Db = ReturnType<typeof createServerClient>;

/**
 * True when this person must be told "not found" for a gated page. Reads through their OWN client, so the database still decides
 * (RLS for memberships, `platform_access()` for the console). Anything unreadable answers false: the page runs its own check
 * and refuses there, so a failed read here can never open a page, it only leaves the late (streamed) answer.
 */
async function refusedByGate(db: Db, userId: string, gate: Gate, activeTenant: string | null): Promise<boolean> {
  if (gate === "platform_admin") {
    const { data, error } = await db.rpc("platform_access");
    const row = error ? null : parseAccess(data);
    return row !== null && !row.adminRow;
  }
  const { data, error } = await db.from("memberships").select("tenant_id, role, tenants!inner(id, slug, name, timezone, status)").eq("user_id", userId).eq("active", true);
  if (error) return false;
  const rows: MembershipRow[] = [];
  for (const r of data ?? []) {
    const t = Array.isArray(r.tenants) ? r.tenants[0] : r.tenants;
    if (t) rows.push({ tenantId: r.tenant_id as string, role: r.role as MemberRole, tenant: { id: t.id as string, slug: t.slug as string, name: t.name as string, timezone: t.timezone as string, status: t.status as MembershipRow["tenant"]["status"] } });
  }
  const active = chooseActiveMembership(rows, activeTenant);
  return active !== null && !roleAllows(active.role, ["owner"]);
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  // Fail closed: missing configuration throws rather than skipping auth.
  const env = publicEnv();

  // With Fluid compute, create a new client on each request.
  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Do not run code between createServerClient and getClaims(): it refreshes
  // the session cookie. Removing it causes random sign-outs.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims;

  if (!user && !isPublicPath(request.nextUrl.pathname)) {
    return NextResponse.redirect(new URL(signInPathFor(request.nextUrl.pathname, request.nextUrl.search), request.url));
  }

  const gate = user?.sub ? gateFor(request.nextUrl.pathname) : null;
  if (gate && (await refusedByGate(supabase, user!.sub as string, gate, request.cookies.get(ACTIVE_TENANT_COOKIE)?.value ?? null))) {
    const notFound = NextResponse.rewrite(new URL(GATE_NOT_FOUND_PATH, request.url));
    supabaseResponse.cookies.getAll().forEach((c) => notFound.cookies.set(c)); // keep the refreshed session
    return notFound;
  }

  // Return supabaseResponse as-is so refreshed cookies reach the browser.
  return supabaseResponse;
}
