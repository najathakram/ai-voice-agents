import { describe, expect, it } from "vitest";
import { gateFor, isPublicPath } from "@/lib/route-access";

describe("gateFor (Q95 B4: pages that answer a real 404 to people who may not use them)", () => {
  it.each([
    ["/billing", "owner"],
    ["/billing/anything", "owner"],
    ["/admin", "platform_admin"],
    ["/admin/keys", "platform_admin"],
    ["/admin/tenants/abc", "platform_admin"],
  ])("%s is gated for %s", (p, gate) => expect(gateFor(p)).toBe(gate));
  it.each(["/", "/calls", "/settings/team", "/billingx", "/administrator", "/api/billing", "/auth/login", "/setup"])("%s is not gated", (p) => expect(gateFor(p)).toBeNull());
});

describe("isPublicPath", () => {
  it.each(["/auth/login", "/auth/confirm", "/api/webhooks/phonic", "/api/jobs/process-inbox", "/api/tools/knowledge", "/api/tools/emergency", "/api/health", "/manifest.webmanifest", "/sw.js", "/offline"])(
    "%s is public",
    (p) => expect(isPublicPath(p)).toBe(true),
  );
  it.each(["/", "/calls", "/calls/1", "/admin", "/api/calls", "/authx", "/api/healthz-admin", "/api/webhooksevil", "/api/jobsx", "/api/tools", "/api/toolsx/a", "/api/tool/knowledge", "/offline/x", "/sw.json"])(
    "%s requires a session",
    (p) => expect(isPublicPath(p)).toBe(false),
  );
});
