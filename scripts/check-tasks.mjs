#!/usr/bin/env node
// Validates factory/TASKS.csv, the one task ledger: shape, ids, statuses, dependencies, work-in-progress limit.
// Runs in `pnpm check:docs`, the pre-commit hook and CI. Exit 1 on an error; warnings never fail.
import { ETA, HEADER, STATUSES, isOpen, readConfig, readTasks, repoRoot } from "./lib/tasks.mjs";

const root = repoRoot() ?? process.cwd();
const { header, rows, tasks } = readTasks(root);
const cfg = readConfig(root);
const errors = [], warnings = [];
if (header.join(",") !== HEADER.join(",")) errors.push(`header must be: ${HEADER.join(",")}`);
const ids = new Set();
rows.forEach((r, i) => { if (r.length !== HEADER.length) errors.push(`row ${i + 2} (${r[0]}): ${r.length} fields, expected ${HEADER.length} (quote any comma)`); });
for (const t of tasks) {
  if (!/^[A-Z][A-Z0-9-]*$/i.test(t.id)) errors.push(`bad id "${t.id}"`);
  if (ids.has(t.id)) errors.push(`duplicate id ${t.id}`);
  ids.add(t.id);
  if (!STATUSES.includes(t.status)) errors.push(`${t.id}: unknown status "${t.status}"`);
  if (!t.title.trim()) errors.push(`${t.id}: empty title`);
  if (!t.owner.trim()) errors.push(`${t.id}: owner is empty (a lane such as lead or ui; "group" for a heading; "owner" when only the owner can do it)`);
  if (!t.does.trim()) errors.push(`${t.id}: "does" is empty (say in plain words what the task will do)`);
  const finished = t.status.startsWith("DONE");
  if (!finished && !ETA.test(t.eta)) errors.push(`${t.id}: eta must be YYYY-MM-DD, or "owner" when it waits on the owner (got "${t.eta}")`);
  if (isOpen(t.status) && !t.estimate.trim()) errors.push(`${t.id}: an open task needs an estimate of working time`);
  if (/^(IN_PROGRESS|BLOCKED_OWNER)/.test(t.status) && !t.evidence.trim()) errors.push(`${t.id}: ${t.status} needs evidence (branch, brief or what blocks it)`);
}
for (const t of tasks) for (const d of t.depends_on.split(/\s+/).filter(Boolean)) if (!ids.has(d)) errors.push(`${t.id}: depends on unknown id ${d}`);
const wip = tasks.filter((t) => t.status.startsWith("IN_PROGRESS"));
if (wip.length > cfg.wipLimit) warnings.push(`${wip.length} tasks in progress, limit ${cfg.wipLimit}: ${wip.map((t) => t.id).join(" ")}`);
if (process.argv.includes("--overdue")) {
  const today = new Date().toISOString().slice(0, 10);
  for (const t of tasks) if (!t.status.startsWith("DONE") && ETA.test(t.eta) && t.eta !== "owner" && t.eta < today) errors.push(`${t.id}: overdue since ${t.eta} (${t.title}). Do it, or move the date and say why in the row`);
}
for (const w of warnings) console.log(`  ⚠ ${w}`);
if (errors.length) { console.error(`✖ factory/TASKS.csv:\n  - ${errors.join("\n  - ")}`); process.exit(1); }
console.log(`✔ factory/TASKS.csv: ${tasks.length} tasks, ${wip.length} in progress (limit ${cfg.wipLimit}), ${tasks.filter((t) => t.status === "NOT_STARTED").length} not started`);
