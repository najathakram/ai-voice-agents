/** The marketing site lives on these hosts; every other host (my.oiee.io live, app.oiee.io staging, localhost) serves the dashboard. */
export const SITE_HOSTS = new Set(["oiee.io", "www.oiee.io"]);
export const APP_ORIGIN = "https://my.oiee.io";

/** Pages the site serves. They live under /site internally so "/" stays the dashboard's Today page on the app host. */
const SITE_PAGES = new Set(["/", "/terms", "/privacy"]);

export type SiteDecision =
  | { kind: "app" } // not a site host: nothing changes
  | { kind: "rewrite"; pathname: string } // serve the site page
  | { kind: "redirect"; url: string } // a dashboard path asked on the site host: send it to the app
  | { kind: "pass" }; // api and static files: same on every host

const STATIC = /^\/(_next\/|icons\/|brand\/|favicon\.ico$|robots\.txt$|sw\.js$|manifest\.webmanifest$)/;

const sitePath = (page: string) => (page === "/" ? "/site" : `/site${page}`);

/** The maps for next.config's beforeFiles. The proxy never rewrites to an absolute URL: Vercel served it as another website (Q166). */
export const SITE_REWRITES = [...SITE_HOSTS].flatMap((host) =>
  [...SITE_PAGES].map((page) => ({ source: page, destination: sitePath(page), has: [{ type: "host" as const, value: host.replaceAll(".", "\\.") }] })),
);

export function decideSiteRoute(host: string | null, pathname: string, search = ""): SiteDecision {
  const h = (host ?? "").toLowerCase().replace(/:\d+$/, "");
  if (!SITE_HOSTS.has(h)) return { kind: "app" };
  // Webhooks, jobs and tools keep working on every host.
  if (pathname.startsWith("/api/") || STATIC.test(pathname)) return { kind: "pass" };
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (SITE_PAGES.has(clean)) return { kind: "rewrite", pathname: sitePath(clean) };
  return { kind: "redirect", url: `${APP_ORIGIN}${pathname}${search}` };
}
