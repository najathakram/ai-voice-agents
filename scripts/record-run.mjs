#!/usr/bin/env node
// Appends one measured row to factory/metrics.jsonl. The lead runs it at every merge or failed review.
// node scripts/record-run.mjs --task ID --what "text" [--agents n --tokens n --minutes n --reviewRounds n --result merged|failed] [--note "text"]
// node scripts/record-run.mjs --retro --note "rule changed and the evidence"
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, existsSync } from "node:fs";

const args = process.argv.slice(2);
const row = { type: args.includes("--retro") ? "retro" : "run", date: new Date().toISOString().slice(0, 10) };
for (let i = 0; i < args.length; i++) {
  if (!args[i].startsWith("--") || args[i] === "--retro") continue;
  const k = args[i].slice(2), v = args[++i];
  row[k] = /^\d+$/.test(v ?? "") ? Number(v) : v;
}
if (row.type === "run" && (!row.task || !row.what)) { console.error("need --task and --what"); process.exit(1); }
if (row.type === "retro" && !row.note) { console.error("a retro needs --note (the rule changed and its evidence)"); process.exit(1); }
try { row.sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(); } catch { /* not a repo */ }
const f = "factory/metrics.jsonl";
appendFileSync(f, JSON.stringify(row) + "\n");
const n = existsSync(f) ? readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean).length : 0;
console.log(`recorded ${row.type} (${n} rows in ${f})`);
