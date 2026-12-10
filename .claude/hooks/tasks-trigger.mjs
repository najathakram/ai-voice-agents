#!/usr/bin/env node
/**
 * Automatic triggers for the task list (owner request 2026-12-10). One script, two events, chosen by hook_event_name:
 *   PostToolUse       after any Edit, Write or Bash call: when factory/TASKS.csv no longer matches the board, check the
 *                     list. A broken list is reported to Claude at once (exit 2); a valid one rewrites factory/TASKS.md.
 *   UserPromptSubmit  one line of context with every request: counts, overdue tasks, and the rule that new work is a
 *                     row before it starts.
 * Silent and exit 0 outside a project that has factory/TASKS.csv. Wired in .claude/settings.json; proven by pnpm test:gate.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

let input = {};
try { input = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { input = {}; }
const topOf = (d) => {
  try { return execFileSync("git", ["-C", d, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; }
};
const here = input.cwd || process.cwd();
const root = [process.env.CLAUDE_PROJECT_DIR, topOf(here), here].find((d) => d && existsSync(path.join(d, "factory", "TASKS.csv")));
if (!root) process.exit(0);
const lib = (f) => import(pathToFileURL(path.join(root, "scripts", f)).href);

try {
  if (input.hook_event_name === "UserPromptSubmit") {
    const { readTasks } = await lib("lib/tasks.mjs");
    const { tasks } = readTasks(root);
    const today = new Date().toISOString().slice(0, 10);
    const n = (f) => tasks.filter(f).length;
    const late = tasks.filter((t) => !t.status.startsWith("DONE") && /^\d{4}-/.test(t.eta) && t.eta < today).map((t) => t.id);
    console.log(
      `Task list (factory/TASKS.csv): ${n((t) => t.status.startsWith("IN_PROGRESS"))} in progress, ${n((t) => t.status === "NOT_STARTED")} queued` +
        `${late.length ? `, OVERDUE: ${late.join(" ")}` : ", none overdue"}. Work that is not a row yet becomes a row before it starts.`,
    );
  } else {
    const { syncBoard } = await lib("tasks-board.mjs");
    let board;
    try { board = syncBoard(root); } catch { board = { stale: true, write() {} }; }
    if (!board.stale) process.exit(0);
    try {
      execFileSync("node", [path.join(root, "scripts", "check-tasks.mjs")], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      process.stderr.write(`The task list is broken after this change (hook .claude/hooks/tasks-trigger.mjs). Fix factory/TASKS.csv now:\n${e.stderr || e.message}`);
      process.exit(2);
    }
    syncBoard(root).write();
  }
} catch { /* a trigger never breaks a session */ }
process.exit(0);
