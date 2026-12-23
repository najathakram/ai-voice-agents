import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { decideSiteRoute } from "@/lib/site-host";
import { proxy } from "@/proxy";
import nextConfig from "../../next.config";

describe("decideSiteRoute", () => {
  it.each(["my.oiee.io", "app.oiee.io", "oiee-staging.vercel.app", "localhost:3100", null, "oiee.io.evil.com"])("%s keeps the dashboard", (h) =>
    expect(decideSiteRoute(h, "/").kind).toBe("app"),
  );
  it.each([["oiee.io", "/", "/site"], ["www.oiee.io", "/", "/site"], ["OIEE.io:443", "/terms", "/site/terms"], ["oiee.io", "/privacy/", "/site/privacy"]])(
    "%s %s serves the site",
    (h, p, to) => expect(decideSiteRoute(h, p)).toEqual({ kind: "rewrite", pathname: to }),
  );
  it.each(["/api/webhooks/stripe", "/api/jobs/billing", "/api/health", "/_next/static/a.js", "/icons/favicon.svg", "/robots.txt", "/sw.js"])(
    "%s passes on the site host",
    (p) => expect(decideSiteRoute("oiee.io", p).kind).toBe("pass"),
  );
  it("sends dashboard paths on the site host to the app, keeping the query", () => {
    expect(decideSiteRoute("oiee.io", "/auth/login", "?next=%2Fcalls")).toEqual({ kind: "redirect", url: "https://my.oiee.io/auth/login?next=%2Fcalls" });
    expect(decideSiteRoute("www.oiee.io", "/calls").kind).toBe("redirect");
  });
});

// Q166: Vercel took an absolute rewrite on the site host for another website and served that site's page instead.
describe("site pages are served without an absolute URL", () => {
  it.each(["oiee.io", "www.oiee.io"])("%s: the proxy lets the page pass and next.config maps it", async (host) => {
    for (const path of ["/", "/terms", "/privacy"]) {
      const res = await proxy(new NextRequest(`http://${host}${path}`, { headers: { host } }));
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
    const rewrites = await nextConfig.rewrites!();
    const beforeFiles = Array.isArray(rewrites) ? [] : (rewrites.beforeFiles ?? []);
    const mine = beforeFiles.filter((r) => r.has?.some((h) => h.type === "host" && new RegExp(`^${h.value}$`).test(host)));
    expect(mine.map((r) => [r.source, r.destination])).toEqual([["/", "/site"], ["/terms", "/site/terms"], ["/privacy", "/site/privacy"]]);
  });
});
