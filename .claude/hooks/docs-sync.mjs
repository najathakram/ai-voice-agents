#!/usr/bin/env node
/**
 * Stop hook: the docs move with the code (owner request 2026-12-09).
 *
 * Blocks the end of a turn once (exit 2, message to Claude) when COMMITTED work is ahead of its documents:
 *   1. code map   - source files (src/, supabase/, scripts/) changed in commits after the last commit that
 *                   touched .claude/code-map/  -> update the area entries, _meta.json and CHANGELOG.md
 *   2. lessons    - a `fix:` / `fix(...)` commit after the last commit that touched .claude/lessons/
 *                   -> record the lesson, or bump _meta.json updatedAt when there is no transferable lesson
 *   4. metrics   - a merge commit after the last change to factory/metrics.jsonl, unless the merge itself
 *                   added lines to that file (merges into main are merge commits
 *                   only, owner decision 2026-12-10) -> scripts/record-run.mjs
 *   3. status     - source changed after the last commit that touched factory/CURRENT.md
 *                   -> update the status note (and factory/TASKS.csv when a task moved)
 *   5. tasks      - code or tests (src/, supabase/, scripts/, tests/, .github/) changed after the last commit that
 *                   touched factory/TASKS.csv -> update the task's status and evidence, or add the row
 * Uncommitted work is ignored on purpose: builders may be mid-change in the same worktree.
 * Never blocks twice in a row (stop_hook_active), never blocks outside a git repo or before the map exists.
 * Wired in .claude/settings.json. Validators: `pnpm check:docs`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// The merge check lives in a library; if it cannot load it is reported as a problem below, never skipped silently.
let unmeasuredMerges = () => [];
let mergeCheckError = null;
try {
  ({ unmeasuredMerges } = await import("../../scripts/lib/unmeasured-merges.mjs"));
} catch (e) {
  mergeCheckError = e;
}

// Git hooks set GIT_DIR and friends and `-C` does not override them: run git without any GIT_* variable.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

let input = {};
try {
  input = JSON.parse(readFileSync(0, "utf8") || "{}");
} catch {
  input = {};
}
if (input.stop_hook_active) process.exit(0);

const topOf = (d) => {
  try {
    return execFileSync("git", ["-C", d, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: cleanEnv() }).trim();
  } catch {
    return "";
  }
};
const here = input.cwd || process.cwd();
const root = [process.env.CLAUDE_PROJECT_DIR, topOf(here), here].find((d) => d && existsSync(path.join(d, ".claude", "code-map"))) || here;
const git = (...args) => {
  try {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: cleanEnv() }).trim();
  } catch {
    return null;
  }
};
if (git("rev-parse", "--is-inside-work-tree") !== "true") process.exit(0);
if (!existsSync(path.join(root, ".claude", "code-map"))) process.exit(0);

// Records may sit on the open records branch that already contains this commit: read them from there.
const records = git("for-each-ref", "--contains", "HEAD", "--sort=-committerdate", "--count=1", "--format=%(refname)", "refs/heads/chore/records-*");
// A rebase keeps the author date, so old records moved on top of a new merge do not count for it.
const REF = records && Number(git("log", "-1", "--no-merges", "--format=%at", `HEAD..${records}`)) >= Number(git("log", "-1", "--format=%ct", "HEAD")) ? records : "HEAD";
const SOURCE = ["src", "supabase", "scripts"];
const lastTouch = (p) => git("log", "-1", "--format=%H", REF, "--", p) || null;
const changedSince = (sha, paths = SOURCE) =>
  sha ? (git("diff", "--name-only", `${sha}`, REF, "--", ...paths) || "").split(/\r?\n/).filter(Boolean) : [];

const problems = [];

const mapSha = lastTouch(".claude/code-map");
const mapDrift = changedSince(mapSha);
if (mapDrift.length) {
  problems.push(
    `Code map is behind: ${mapDrift.length} source file(s) changed after the last map commit, e.g.\n` +
      mapDrift.slice(0, 6).map((f) => `    ${f}`).join("\n") +
      "\n  Update the affected area entries, _meta.json mappedSha and one CHANGELOG.md line (code-map skill).",
  );
}

const lessonsSha = lastTouch(".claude/lessons");
if (lessonsSha) {
  const fixes = (git("log", "--format=%h %s", `${lessonsSha}..${REF}`) || "")
    .split(/\r?\n/)
    .filter((l) => /^\w+ fix(\([^)]*\))?!?:/.test(l));
  if (fixes.length) {
    problems.push(
      `Lessons not recorded for ${fixes.length} fix commit(s) since the register last changed, e.g.\n` +
        fixes.slice(0, 4).map((l) => `    ${l}`).join("\n") +
        "\n  Add an entry to .claude/lessons/LESSONS.md and the digest, or bump _meta.json updatedAt if none applies.",
    );
  }
}

const statusPath = "factory/CURRENT.md";
if (existsSync(path.join(root, statusPath))) {
  const statusDrift = changedSince(lastTouch(statusPath), ["src", "supabase"]);
  if (statusDrift.length) {
    problems.push(
      `Status note is behind: ${statusDrift.length} source file(s) changed after ${statusPath} was last updated.\n` +
        "  Update factory/CURRENT.md (and factory/TASKS.csv if a task moved) in the same or the next commit.",
    );
  }
}

const tasksPath = "factory/TASKS.csv";
if (existsSync(path.join(root, tasksPath))) {
  const taskDrift = changedSince(lastTouch(tasksPath), ["src", "supabase", "scripts", "tests", ".github"]);
  if (taskDrift.length) {
    problems.push(
      `Task list is behind: ${taskDrift.length} file(s) changed after ${tasksPath} was last updated, e.g. ${taskDrift[0]}\n` +
        "  Update the task's status and evidence in factory/TASKS.csv, or add the row this work belongs to (pnpm tasks).",
    );
  }
}

const metricsPath = "factory/metrics.jsonl";
let integration = "";
try {
  integration = JSON.parse(readFileSync(path.join(root, "factory", "process.json"), "utf8")).integrationBranch;
} catch {
  integration = "";
}
if (existsSync(path.join(root, metricsPath)) && git("rev-parse", "--abbrev-ref", "HEAD") === integration) {
  let merges = [];
  try {
    if (mergeCheckError) throw mergeCheckError;
    merges = unmeasuredMerges(root, metricsPath, undefined, REF);
  } catch (e) {
    problems.push(`The merge check could not run (${e instanceof Error ? e.message : String(e)}); fix scripts/lib/unmeasured-merges.mjs.`);
  }
  if (merges.length) {
    problems.push(
      `${merges.length} merge(s) without a measured row, e.g. ${merges[0]}\n` +
        '  Run: node scripts/record-run.mjs --task <id> --what "<text>" --agents n --tokens n --minutes n --reviewRounds n --result merged',
    );
  }
}

if (problems.length) {
  process.stderr.write(`Docs are behind the committed code (hook .claude/hooks/docs-sync.mjs):\n- ${problems.join("\n- ")}\n`);
  process.exit(2);
}
process.exit(0);
