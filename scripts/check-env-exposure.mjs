#!/usr/bin/env node
/**
 * Fails if a server-only secret could reach the browser:
 *  1. any server-only env VALUE from .env.local appears in the client bundle (.next/static), or
 *  2. a "use client" module reads a non-NEXT_PUBLIC_ env var, or imports src/server/**.
 * Prints names only, never values. Run after `pnpm build`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SERVER_ONLY = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL", "JOB_RUNNER_SECRET", "PHONIC_API_KEY", "PHONIC_WEBHOOK_SECRET", "TWILIO_AUTH_TOKEN", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "GOOGLE_CLIENT_SECRET", "TOKEN_ENCRYPTION_KEY", "RESEND_API_KEY"];
const failures = [];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const env = {};
if (existsSync(".env.local")) {
  for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^"|"$/g, "");
  }
}

const staticFiles = walk(".next/static").filter((f) => /\.(js|css|html|json)$/.test(f));
if (staticFiles.length === 0) failures.push("no client bundle found: run `pnpm build` first");
const secrets = SERVER_ONLY.filter((k) => (env[k] ?? "").length >= 12);
for (const file of staticFiles) {
  const text = readFileSync(file, "utf8");
  for (const k of secrets) if (text.includes(env[k])) failures.push(`${k} value found in ${file}`);
  if (/sb_secret_[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+/=]{20,}/.test(text)) failures.push(`secret-shaped token in ${file}`);
}

for (const file of walk("src").filter((f) => /\.(ts|tsx)$/.test(f))) {
  const text = readFileSync(file, "utf8");
  if (!/^\s*["']use client["']/m.test(text.slice(0, 200))) continue;
  for (const m of text.matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
    if (!m[1].startsWith("NEXT_PUBLIC_")) failures.push(`client module ${file} reads ${m[1]}`);
  }
  if (/from\s+["']@\/server\//.test(text)) failures.push(`client module ${file} imports src/server`);
}

if (failures.length) {
  console.error(`env exposure check FAILED (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`env exposure check passed: ${staticFiles.length} client files, ${secrets.length} secret values checked`);
