#!/usr/bin/env node
/**
 * Resume scan: what any new session (any account, any machine with this checkout) must know before it starts.
 * Everything is derived from the repository, never from a chat history: worktrees with uncommitted or unmerged
 * work, the open rows of factory/TASKS.csv, the newest handoff card, and whether a process review is due.
 * Wired as the SessionStart hook in .claude/settings.json; also `pnpm resume`.
 * `--check-remote` (pre-push hook): exit 1 when origin is not the expected repository.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { isOpen, nextTask, readConfig, readTasks, repoRoot } from "./lib/tasks.mjs";

const root = repoRoot();
if (!root) process.exit(0);
const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const git = (cwd, ...a) => run("git", ["-C", cwd, ...a]);
if (git(root, "rev-parse", "--is-inside-work-tree") !== "true" || !existsSync(path.join(root, "factory", "process.json"))) process.exit(0);
const cfg = readConfig(root);

const origin = git(root, "remote", "get-url", "origin");
const remoteOk = origin.toLowerCase().includes(cfg.expectedRemote.toLowerCase());
if (process.argv.includes("--check-remote")) {
  if (!remoteOk) { console.error(`pre-push: origin is ${origin}, expected ${cfg.expectedRemote}. Not pushing.`); process.exit(1); }
  const ghUser = run("gh", ["config", "get", "user", "-h", "github.com"]);
  const owner = cfg.expectedRemote.split("/")[0];
  if (ghUser && ghUser.toLowerCase() !== owner.toLowerCase()) console.error(`pre-push: warning: gh is signed in as another account than ${owner}; switch with "gh auth switch" before using gh on this repo.`);
  process.exit(0);
}

const out = [];
const integ = cfg.integrationBranch;
const here = git(root, "rev-parse", "--abbrev-ref", "HEAD");
out.push(`RESUME ${cfg.expectedRemote} · here: ${here} @ ${git(root, "rev-parse", "--short", "HEAD")} · integration branch: ${integ}${remoteOk ? "" : ` · WARNING origin is ${origin}`}`);
if (here !== integ) out.push(`! This session is not on ${integ}. Lead sessions start in its worktree.`);

const pushed = (br) => { const up = git(root, "rev-parse", "--abbrev-ref", `${br}@{upstream}`); return Boolean(up) && git(root, "rev-list", "--count", `${up}..${br}`) === "0"; };
const ahead = (ref) => Number(git(root, "rev-list", "--count", `${integ}..${ref}`) || 0);
const blocks = git(root, "worktree", "list", "--porcelain").split(/\r?\n\r?\n/);
const seen = new Set();
const dirty = [], unmerged = [], removable = [];
for (const b of blocks) {
  const p = (b.match(/^worktree (.+)$/m) || [])[1];
  const br = (b.match(/^branch refs\/heads\/(.+)$/m) || [])[1];
  if (!p) continue;
  if (br) seen.add(br);
  const name = path.basename(p);
  const n = git(p, "status", "--porcelain").split(/\r?\n/).filter((l) => l && l.trim() !== "?? .claude/pipeline/" && !/supabase\/config\.jsonc$|\.env\.local$/.test(l)).length;
  const a = br && br !== integ && br !== cfg.mainBranch ? ahead(br) : 0;
  if (n) dirty.push(`${name} (${br ?? "detached"}): ${n} file(s)`);
  if (a) unmerged.push(`${br} +${a} (worktree ${name}${pushed(br) ? "" : ", NOT PUSHED"})`);
  if (!n && !a && br && br !== integ && br !== cfg.mainBranch) removable.push(name);
}
for (const br of git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads").split(/\r?\n/).filter(Boolean)) {
  if (seen.has(br) || br === integ || br === cfg.mainBranch) continue;
  const a = ahead(br);
  if (a) unmerged.push(`${br} +${a} (no worktree${pushed(br) ? "" : ", NOT PUSHED"})`);
}
if (dirty.length) out.push(`UNCOMMITTED work (verify against its brief, then commit or discard): ${dirty.join("; ")}`);
if (unmerged.length) out.push(`UNMERGED branches (each needs a task row that says why): ${unmerged.join("; ")}`);
if (removable.length) out.push(`Merged worktrees, removable with the owner's go-ahead: ${removable.join(", ")}`);
if (!pushed(integ)) out.push(`${integ} has commits that are not on GitHub: push before ending the session or switching account.`);
const mainBehind = Number(git(root, "rev-list", "--count", `${cfg.mainBranch}..${integ}`) || 0);
if (mainBehind) out.push(`${cfg.mainBranch} is ${mainBehind} commits behind ${integ} (merge is an owner decision, task P08).`);
// The list below is only as new as this checkout (L-080): say so when origin has moved on (last fetch; no network here).
const behind = Number(git(root, "rev-list", "--count", `HEAD..origin/${integ}`) || 0);
if (behind) out.push(`STALE: this checkout is ${behind} commits behind origin/${integ}; the tasks below may be done already. Read the list there before planning.`);

try {
  const { tasks } = readTasks(root);
  const open = tasks.filter((t) => isOpen(t.status));
  const active = open.filter((t) => t.status !== "NOT_STARTED");
  const queued = open.filter((t) => t.status === "NOT_STARTED");
  out.push(`TASKS (factory/TASKS.csv is the only list): ${active.length} active, ${queued.length} queued`);
  for (const t of active) out.push(`  ${t.id} ${t.status}: ${t.title.slice(0, 70)}`);
  for (const t of queued.slice(0, 6)) out.push(`  ${t.id} next: ${t.title.slice(0, 70)}`);
  if (queued.length > 6) out.push(`  +${queued.length - 6} more queued (all of them: factory/TASKS.md)`);
  const today = new Date().toISOString().slice(0, 10);
  const late = tasks.filter((t) => !t.status.startsWith("DONE") && /^\d{4}-/.test(t.eta) && t.eta < today);
  if (late.length) out.push(`OVERDUE (do it, or move the date and say why in the row): ${late.map((t) => `${t.id} ${t.eta}`).join(", ")}`);
  const { next } = nextTask(tasks);
  out.push(next ? `NEXT (node scripts/next-task.mjs): ${next.id} ${next.title.slice(0, 70)}` : "NEXT: nothing can be taken; every open task waits on the owner or on another task.");
} catch (e) { out.push(`! factory/TASKS.csv unreadable: ${e.message}`); }

const hDir = path.join(root, ".claude", "handoffs");
if (existsSync(hDir)) {
  const cards = readdirSync(hDir).filter((f) => f.endsWith(".md") && !f.includes("prompt")).sort();
  if (cards.length) out.push(`Newest handoff card: .claude/handoffs/${cards[cards.length - 1]}`);
}
const mPath = path.join(root, "factory", "metrics.jsonl");
if (existsSync(mPath)) {
  const rows = readFileSync(mPath, "utf8").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const lastRetro = rows.map((r) => r.type).lastIndexOf("retro");
  const since = rows.slice(lastRetro + 1).filter((r) => r.type === "run");
  const rework = [...new Set(since.filter((r) => (r.reviewRounds ?? 0) >= cfg.reworkRounds).map((r) => r.task))];
  if (since.length >= cfg.retroEvery) out.push(`PROCESS REVIEW DUE: ${since.length} runs since the last one. Do it first (factory/PROCESS.md, "Improve").`);
  if (rework.length) out.push(`Rework alert (${cfg.reworkRounds}+ review rounds): ${rework.join(", ")}. Spec and model tests before more code.`);
}
out.push("Rules: factory/PROCESS.md. Check plan usage now; at 85% context or 90% weekly: commit, update factory/CURRENT.md, stop.");
console.log(out.join("\n"));
