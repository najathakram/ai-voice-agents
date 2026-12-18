import { updateSession } from "@/lib/supabase/proxy";
import { decideSiteRoute } from "@/lib/site-host";
import { NextResponse, type NextRequest } from "next/server";

export async function proxy(request: NextRequest) {
  // The oiee.io marketing site needs no session: serve it before any Supabase call.
  const site = decideSiteRoute(request.headers.get("host"), request.nextUrl.pathname, request.nextUrl.search);
  if (site.kind === "rewrite") return NextResponse.rewrite(new URL(site.pathname, request.url));
  if (site.kind === "redirect") return NextResponse.redirect(site.url);
  if (site.kind === "pass") return NextResponse.next();
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - images - .svg, .png, .jpg, .jpeg, .gif, .webp
     * Feel free to modify this pattern to include more paths.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
