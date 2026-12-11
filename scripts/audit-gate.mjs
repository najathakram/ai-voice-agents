#!/usr/bin/env node
// Dependency audit gate: fails on a high or critical advisory in production dependencies.
//
//   node scripts/audit-gate.mjs        (run through `pnpm audit:gate`)
//
// Fails closed. Only a known network outage (an error code such as ECONNREFUSED, or a 5xx answer from the
// registry) warns and passes, after one retry; the skip is also written to $GITHUB_STEP_SUMMARY so it is seen.
// Anything else (empty output, output that is not JSON, a lockfile or other pnpm error, pnpm missing) fails.
// Exit codes: 0 clean or registry outage, 1 finding, 2 the gate itself could not run.
// The outage list follows RouteFlow scripts/ci-audit-critical.mjs.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NETWORK_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN"]);
// Text patterns (RouteFlow list): the registry or transport failed us, it did not find anything.
const OUTAGE_TEXT = [
  /audit endpoint returned an error/i,
  /ENOAUDIT/,
  /\b(npm (warn|error)|HTTP|status)\b[^\n]*\b5\d\d\b/i,
  /being retired/i,
];

/**
 * Reads one audit attempt. status: "pass", "fail" (finding), "outage" (known network failure) or "error"
 * (anything else, including unparseable output).
 */
export function judge(stdout, spawnErrorCode) {
  if (spawnErrorCode && NETWORK_CODES.has(spawnErrorCode)) return { status: "outage", why: spawnErrorCode };
  if (spawnErrorCode) return { status: "error", why: `could not run pnpm: ${spawnErrorCode}` };
  const text = String(stdout ?? "");
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    return OUTAGE_TEXT.some((re) => re.test(text))
      ? { status: "outage", why: "registry error text" }
      : { status: "error", why: "audit output is not JSON" };
  }
  const v = report?.metadata?.vulnerabilities;
  if (v && typeof v === "object") {
    const high = Number(v.high) || 0;
    const critical = Number(v.critical) || 0;
    return { status: high + critical > 0 ? "fail" : "pass", high, critical };
  }
  const code = String(report?.error?.code ?? "");
  if (NETWORK_CODES.has(code)) return { status: "outage", why: code };
  if (code === "ERR_PNPM_AUDIT_BAD_RESPONSE" && /\b5\d\d\b/.test(String(report?.error?.message ?? ""))) {
    return { status: "outage", why: "registry 5xx" };
  }
  return { status: "error", why: code ? `pnpm error ${code}` : "audit output has no vulnerability counts" };
}

const TIMEOUT_MS = 120_000;

export function runPnpmAudit() {
  const r = spawnSync("pnpm", ["audit", "--prod", "--audit-level", "high", "--json"], {
    encoding: "utf8",
    shell: process.platform === "win32",
    maxBuffer: 32 * 1024 * 1024,
    timeout: TIMEOUT_MS,
  });
  return { stdout: r.stdout, errorCode: r.error?.code };
}

function note(line) {
  console.log(line);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `${line.replace(/^::\w+::/, "")}\n`);
}

/** One try plus one retry, and only an outage is retried. `run` is injectable for tests. */
export function main(run = runPnpmAudit) {
  let result;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const out = run();
    result = judge(out.stdout, out.errorCode);
    if (result.status !== "outage") break;
  }
  if (result.status === "outage") {
    note(`::warning::audit-gate SKIPPED, registry unavailable (${result.why}); the audit did not run.`);
    return 0;
  }
  if (result.status === "error") {
    console.log(`::error::audit-gate could not read an audit answer: ${result.why}.`);
    return 2;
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
