#!/usr/bin/env node
// Dependency audit gate: fails on a high or critical advisory in production dependencies.
//
//   node scripts/audit-gate.mjs        (run through `pnpm audit:gate`)
//
// A registry outage must never wedge CI (RouteFlow lost 12 minutes twice to one): when the audit answer
// cannot be read, this prints a warning and exits 0. A real finding exits 1. Exit codes: 0 clean or audit
// unavailable, 1 finding. The audit level is "high": moderate and low advisories are not gated.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Reads `pnpm audit --json` output. status: "pass", "fail" or "unavailable" (not an audit answer). */
export function judge(stdout) {
  let report;
  try {
    report = JSON.parse(String(stdout));
  } catch {
    return { status: "unavailable", high: 0, critical: 0 };
  }
  const v = report?.metadata?.vulnerabilities;
  if (!v || typeof v !== "object") return { status: "unavailable", high: 0, critical: 0 };
  const high = Number(v.high) || 0;
  const critical = Number(v.critical) || 0;
  return { status: high + critical > 0 ? "fail" : "pass", high, critical };
}

export function main() {
  const r = spawnSync("pnpm", ["audit", "--prod", "--audit-level", "high", "--json"], {
    encoding: "utf8",
    shell: process.platform === "win32",
    maxBuffer: 32 * 1024 * 1024,
  });
  const result = judge(r.stdout);
  if (result.status === "unavailable") {
    console.log("::warning::audit-gate: the audit answer could not be read (registry unavailable?); not failing the build.");
    return 0;
  }
  console.log(`audit-gate: ${result.high} high, ${result.critical} critical in production dependencies.`);
  if (result.status === "fail") {
    console.log("::error::audit-gate: high or critical advisory in production dependencies; run `pnpm audit --prod` for detail.");
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
