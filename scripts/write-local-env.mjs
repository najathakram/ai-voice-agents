#!/usr/bin/env node
/**
 * Writes .env.local for the LOCAL Supabase stack: URL and keys from `supabase status`, plus
 * random per-machine JOB_RUNNER_SECRET and a SYNTHETIC whsec_ webhook secret (not a provider
 * credential). Refuses non-loopback targets. Never prints values. Keeps an existing file
 * unless --force is given.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

if (existsSync(".env.local") && !process.argv.includes("--force")) {
  console.log(".env.local exists; pass --force to rewrite");
  process.exit(0);
}
const out = execFileSync("pnpm", ["exec", "supabase", "status", "-o", "json"], { encoding: "utf8", shell: process.platform === "win32" });
const s = JSON.parse(out.slice(out.indexOf("{")));
const api = s.API_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(api ?? "")) {
  console.error("refusing: supabase status did not report a local API URL");
  process.exit(1);
}
const lines = [
  "APP_ENV=local",
  `NEXT_PUBLIC_SUPABASE_URL=${api.replace("localhost", "127.0.0.1")}`,
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${s.PUBLISHABLE_KEY ?? s.ANON_KEY}`,
  `SUPABASE_SERVICE_ROLE_KEY=${s.SECRET_KEY ?? s.SERVICE_ROLE_KEY}`,
  `SUPABASE_DB_URL=${s.DB_URL}`,
  `JOB_RUNNER_SECRET=${randomBytes(32).toString("base64url")}`,
  `PHONIC_WEBHOOK_SECRET=whsec_${randomBytes(32).toString("base64")}`,
];
if (lines.some((l) => l.endsWith("=undefined"))) {
  console.error("refusing: supabase status output is missing expected keys");
  process.exit(1);
}
writeFileSync(".env.local", lines.join("\n") + "\n", { mode: 0o600 });
console.log("wrote .env.local for the local stack (values not printed)");
