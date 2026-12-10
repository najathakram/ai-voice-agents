#!/usr/bin/env node
// Writes factory/TASKS.md, the readable board, from factory/TASKS.csv (the one task list). Never edit the board by hand.
// `pnpm tasks` writes it; `--check` (pre-commit, check:docs, CI) exits 1 when the board is older than the list.
// The PostToolUse trigger (.claude/hooks/tasks-trigger.mjs) calls syncBoard() after any tool call that changed the list.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readTasks, repoRoot } from "./lib/tasks.mjs";

const cell = (s, max = 400) => {
  const t = String(s || "").replace(/\|/g, "/").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
};
const GROUPS = [
  ["In progress", (t) => t.status.startsWith("IN_PROGRESS"), "in progress"],
  ["Waiting on the owner", (t) => /^(BLOCKED_OWNER|DEFERRED|FIXTURE_VERIFIED_LIVE_BLOCKED)$/.test(t.status), "waiting on the owner"],
  ["Queue, in the order it will be done", (t) => t.status === "NOT_STARTED", "queued"],
  ["Built and tested on fixtures, waiting for the merge", (t) => t.status === "FIXTURE_VERIFIED_NOT_MERGED", "waiting for the merge"],
  ["Done", (t) => t.status.startsWith("DONE"), "done"],
];

/** The board text for a task list. Throws when a task fits no single group. */
export function renderBoard(tasks) {
  const lost = tasks.filter((t) => GROUPS.filter(([, f]) => f(t)).length !== 1);
  if (lost.length) throw new Error(`no single group for ${lost.map((t) => t.id).join(" ")}`);
  const out = [
    "# Task board",
    "",
    "Generated from `factory/TASKS.csv` by `pnpm tasks`. Edit the CSV, never this file.",
    "Every job, review finding, half-done branch and idea is a row there before work starts (factory/PROCESS.md, section 1).",
    "",
    `${tasks.length} tasks: ${GROUPS.map(([, f, label]) => `${tasks.filter(f).length} ${label}`).join("; ")}.`,
    "",
    "ETA is a date, or `owner` when the task waits on the owner. Estimate is working time, not calendar time.",
  ];
  for (const [name, f] of GROUPS) {
    const rows = tasks.filter(f);
    if (!rows.length) continue;
    out.push("", `## ${name} (${rows.length})`, "", "| # | ID | Task | What it does | Status | Needs first | Estimate | ETA | Where it stands |", "|---|---|---|---|---|---|---|---|---|");
    rows.forEach((t, i) => out.push(`| ${i + 1} | ${t.id} | ${cell(t.title)} | ${cell(t.does)} | ${t.status} | ${cell(t.depends_on) || "nothing"} | ${cell(t.estimate) || "none"} | ${cell(t.eta) || "none"} | ${cell(t.evidence, 260) || "not started"} |`));
  }
  return `${out.join("\n")}\n`;
}

/** Compares the board on disk with the list. Returns { stale, write() }. */
export function syncBoard(root) {
  const file = path.join(root, "factory", "TASKS.md");
  const next = renderBoard(readTasks(root).tasks);
  const now = existsSync(file) ? readFileSync(file, "utf8").replace(/\r\n/g, "\n") : "";
  return { stale: now !== next, count: readTasks(root).tasks.length, write: () => writeFileSync(file, next) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const b = syncBoard(repoRoot() ?? process.cwd());
    if (process.argv.includes("--check")) {
      if (b.stale) { console.error("✖ factory/TASKS.md is older than factory/TASKS.csv. Run: pnpm tasks"); process.exit(1); }
      console.log("✔ factory/TASKS.md matches factory/TASKS.csv");
    } else {
      if (b.stale) b.write();
      console.log(`✔ factory/TASKS.md: ${b.count} tasks${b.stale ? "" : " (no change)"}`);
    }
  } catch (e) { console.error(`✖ tasks-board: ${e.message}`); process.exit(1); }
}
