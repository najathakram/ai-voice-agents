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
