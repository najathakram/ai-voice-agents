import { describe, expect, it } from "vitest";
import { isPublicPath } from "@/lib/route-access";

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
