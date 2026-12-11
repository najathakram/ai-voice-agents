import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

describe("next.config headers", () => {
  it("serves the worker uncached and allows worker and manifest from self", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const sw = rules.find((r) => r.source === "/sw.js");
    expect(sw).toBeDefined();
    const get = (k: string) => sw?.headers.find((h) => h.key === k)?.value;
    expect(get("Cache-Control")).toBe("no-cache, no-store, must-revalidate");
    expect(get("Content-Type")).toBe("application/javascript; charset=utf-8");
    const all = rules.find((r) => r.source === "/:path*");
    const csp = all?.headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
  });

  it("allows form posts to self and to Google only (the Connect form's redirect is checked against form-action too)", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = rules.find((r) => r.source === "/:path*");
    const csp = all?.headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
    const directive = csp.split("; ").find((d) => d.startsWith("form-action "));
    expect(directive?.split(" ").slice(1)).toEqual(["'self'", "https://accounts.google.com"]);
  });
});
