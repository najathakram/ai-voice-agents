import { describe, expect, it } from "vitest";
import { decideSiteRoute } from "@/lib/site-host";

describe("decideSiteRoute", () => {
  it.each(["app.oiee.io", "oiee-staging.vercel.app", "localhost:3100", null, "oiee.io.evil.com"])("%s keeps the dashboard", (h) =>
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
    expect(decideSiteRoute("oiee.io", "/auth/login", "?next=%2Fcalls")).toEqual({ kind: "redirect", url: "https://app.oiee.io/auth/login?next=%2Fcalls" });
    expect(decideSiteRoute("www.oiee.io", "/calls").kind).toBe("redirect");
  });
});
