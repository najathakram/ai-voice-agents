// Shared reader for factory/TASKS.csv (the one task ledger) and factory/process.json.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const STATUSES = [
  "NOT_STARTED", "IN_PROGRESS", "IN_PROGRESS_REVIEW_FAILED", "BLOCKED_OWNER", "DEFERRED",
  "FIXTURE_VERIFIED_NOT_MERGED", "FIXTURE_VERIFIED_LIVE_BLOCKED", "DONE", "DONE_DOCS_ONLY",
];
// does = what the task will do, in plain words; estimate = working time; eta = YYYY-MM-DD, or "owner" when it waits on the owner.
export const HEADER = ["id", "gate", "title", "depends_on", "owner", "status", "requirements", "evidence", "does", "estimate", "eta"];
export const ETA = /^(\d{4}-\d{2}-\d{2}|owner)$/;
export const toCsv = (rows) => `${rows.map((r) => r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n")}\n`;
export const isOpen = (s) => /^(NOT_STARTED|IN_PROGRESS|BLOCKED_OWNER)/.test(s);

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); if (row.some((x) => x !== "")) rows.push(row); }
  return rows;
}

export function readTasks(root) {
  const rows = parseCsv(readFileSync(path.join(root, "factory", "TASKS.csv"), "utf8"));
  const [header, ...body] = rows;
  return { header, rows: body, tasks: body.map((r) => Object.fromEntries(HEADER.map((k, i) => [k, r[i] ?? ""]))) };
}

export const readConfig = (root) => JSON.parse(readFileSync(path.join(root, "factory", "process.json"), "utf8"));

/** The checkout this process belongs to: the session's project folder, else the git top level of the current folder. */
export function repoRoot(marker = path.join("factory", "process.json")) {
  let top = "";
  try { top = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* not a repository */ }
  for (const d of [process.env.CLAUDE_PROJECT_DIR, top, process.cwd()]) if (d && existsSync(path.join(d, marker))) return d;
  return null;
}

// owner column: the lane that does the work (lead, ui, voice, platform...). Two values are never taken by automation:
// "group" = a heading over other rows; "owner" = only the owner can do it.
export const NOT_AUTOMATED = ["group", "owner"];
const BUILT = /^(DONE|FIXTURE_VERIFIED)/;
/**
 * The one task to take next: started work before new work, then the queue in file order. Never rows owned by "group" or "owner";
 * only rows whose dependencies are all built. `waiting` lists the open rows that cannot be taken yet.
 */
export function nextTask(tasks) {
  const by = new Map(tasks.map((t) => [t.id, t]));
  const ready = (t) => !NOT_AUTOMATED.includes(t.owner) && t.depends_on.split(/\s+/).filter(Boolean).every((d) => BUILT.test(by.get(d)?.status ?? ""));
  const open = tasks.filter((t) => /^(IN_PROGRESS|NOT_STARTED)/.test(t.status));
  const next = open.filter((t) => t.status.startsWith("IN_PROGRESS")).find(ready) ?? open.filter((t) => t.status === "NOT_STARTED").find(ready) ?? null;
  return { next, waiting: open.filter((t) => !ready(t)) };
}
