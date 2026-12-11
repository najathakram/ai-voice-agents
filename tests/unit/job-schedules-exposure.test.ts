import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * S7 job schedules: net.http_request_queue holds the job runner's Authorization header until pg_net sends it,
 * and pg_net grants its schema to PUBLIC. The Data API must never expose net, cron or vault.
 */
describe("job schedules: secret-holding schemas stay off the Data API", () => {
  const config = readFileSync("supabase/config.jsonc", "utf8");
  const match = /"schemas"\s*:\s*\[([^\]]*)\]/.exec(config);
  const schemas = (match?.[1] ?? "").match(/"[^"]+"/g)?.map((s) => s.slice(1, -1)) ?? [];

  it("finds the exposed schema list", () => {
    expect(schemas.length).toBeGreaterThan(0);
  });

  it.each(["net", "cron", "vault"])("does not expose %s", (name) => {
    expect(schemas).not.toContain(name);
  });
});
