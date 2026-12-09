#!/usr/bin/env node
/** Resets ONLY the local Supabase stack. Refuses any non-loopback target. */
import { execFileSync } from "node:child_process";

const out = execFileSync("pnpm", ["exec", "supabase", "status", "-o", "json"], { encoding: "utf8", shell: process.platform === "win32" });
const status = JSON.parse(out.slice(out.indexOf("{")));
const url = new URL(status.API_URL ?? status.api_url ?? "http://invalid");
if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
  console.error(`refusing to reset non-local target ${url.hostname}`);
  process.exit(1);
}
execFileSync("pnpm", ["exec", "supabase", "db", "reset", "--local"], { stdio: "inherit", shell: process.platform === "win32" });
