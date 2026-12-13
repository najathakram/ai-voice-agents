#!/usr/bin/env node
// Release check (S9): refuses a release while a money or job gate is open. Read-only.
//
//   node --env-file=.env.local scripts/release-check.mjs     (`pnpm release:check` does not load .env.local: export the target's variables first)
//
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY of the TARGET database. Fails closed.
// Exit codes: 0 every gate passes, 1 a gate failed (one "FAIL <gate>: <why>" line each), 2 the check could not run.
// Prints no URL, key, tenant id or Stripe id.
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCsv, readTasks } from "./lib/tasks.mjs";

/** Minutes between runs of each billing job; mirrors src/modules/billing/reconcile.ts (a unit test keeps them equal). */
export const JOB_INTERVALS = { "billing-job": 15, "billing-reconcile-job": 60 };

const ok = ({ data, error }, what) => {
  if (error) throw new Error(`read ${what} failed`);
  return data;
};

/** Reads every fact the gates need. Any failed read throws. */
export async function gather(client, root) {
  const plans = ok(await client.from("billing_plans").select("code, refund_mode, overage_mode, active"), "billing_plans");
  const alerts = ok(await client.from("billing_alerts").select("kind").is("delivered_at", null), "billing_alerts");
  const syncs = ok(
    await client.from("provider_sync_state").select("scope, last_run_at, last_result").eq("provider", "stripe").in("scope", Object.keys(JOB_INTERVALS)),
    "provider_sync_state",
  );
  const [header, ...rows] = parseCsv(readFileSync(path.join(root, "factory", "contract-register.csv"), "utf8"));
  const [status, owner] = [header.indexOf("status"), header.indexOf("owner")];
  if (status < 0 || owner < 0) throw new Error("read contract_register failed");
  return {
    plans,
    undelivered: alerts.reduce((n, a) => ({ ...n, [a.kind]: (n[a.kind] ?? 0) + 1 }), {}),
    heartbeats: Object.fromEntries(Object.keys(JOB_INTERVALS).map((s) => [s, syncs.find((r) => r.scope === s) ?? null])),
    billingRows: rows.filter((r) => r[owner] === "billing").length,
    unverifiedBilling: rows.filter((r) => r[owner] === "billing" && r[status] === "UNVERIFIED").length,
    s5f3: readTasks(root).tasks.find((t) => t.id === "S5-F3")?.status ?? "",
  };
}

/** The open gates, as [{gate, why}]. Empty means the release may go. */
export function judge(facts, nowMs) {
  const fails = [];
  const plan = [];
  const active = facts.plans.filter((p) => p.active);
  if (active.length !== 1) plan.push(`${active.length} active billing plans, exactly 1 is required`);
  else {
    const [p] = active;
    if ((p.refund_mode === "auto" || p.overage_mode !== "off") && (facts.unverifiedBilling > 0 || facts.billingRows === 0)) {
      plan.push(`refund_mode ${p.refund_mode} / overage_mode ${p.overage_mode} rest on ${facts.billingRows === 0 ? "no billing contract rows (treated as unverified)" : `${facts.unverifiedBilling} billing contract rows still UNVERIFIED`}`);
    }
    if (p.overage_mode !== "off" && facts.s5f3 !== "DONE") plan.push(`overage_mode ${p.overage_mode} while S5-F3 is ${facts.s5f3 || "missing"}, not DONE`);
  }
  if (plan.length) fails.push({ gate: "billing_plan", why: plan.join("; ") });

  const kinds = Object.entries(facts.undelivered);
  if (kinds.length) {
    const list = kinds.map(([k, n]) => `${k} x${n}`).join(", ");
    fails.push({ gate: "undelivered_alerts", why: `${list} undelivered; see docs/09-operations.md section "Reviewing undelivered alerts"` });
  }

  const jobs = [];
  for (const [scope, interval] of Object.entries(JOB_INTERVALS)) {
    const hb = facts.heartbeats[scope];
    const age = hb ? (nowMs - Date.parse(hb.last_run_at)) / 60_000 : NaN;
    if (!hb || Number.isNaN(age)) jobs.push(`${scope} has no heartbeat`);
    else if (hb.last_result !== "ok") jobs.push(`${scope} last result is ${hb.last_result}`);
    else if (age > 2 * interval) jobs.push(`${scope} last ran ${Math.floor(age)} minutes ago, limit ${2 * interval}`);
  }
  if (jobs.length) fails.push({ gate: "billing_jobs", why: jobs.join("; ") });
  return fails;
}

/** `deps` is for tests. */
export async function main(env = process.env, { gather: read = gather, log = console.log, now = Date.now } = {}) {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    log("release-check: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be set.");
    return 2;
  }
  let fails;
  try {
    const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    fails = judge(await read(client, root), now());
  } catch (e) {
    // Only our own "read <table> failed" text is printed: other errors can carry the URL or key.
    log(`release-check: could not read the facts${/^read \w+ failed$/.test(e?.message) ? ` (${e.message})` : ""}.`);
    return 2;
  }
  for (const f of fails) log(`FAIL ${f.gate}: ${f.why}`);
  if (!fails.length) log("release-check: every gate passes.");
  return fails.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
