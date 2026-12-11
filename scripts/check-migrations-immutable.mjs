#!/usr/bin/env node
// Refuses edits to migration files that are already on the base branch.
//
//   node scripts/check-migrations-immutable.mjs [--base <ref>]
//
// A migration that has run anywhere (staging, production, a teammate's database) must never change: a new
// file is the only safe way to change the schema. This compares HEAD with its merge base against the base
// branch and fails on any supabase/migrations file that is modified, deleted or renamed. New files pass.
// --base defaults to origin/main, then main. Exit 0 clean, 1 on an edited migration, 2 when the base
// cannot be resolved (a broken range must never read as a clean run).
// Why not RouteFlow's squawk lint: that tool needs a tuned rule set for our RLS and function heavy SQL and a
// binary download. This check is the part of it that protects history, with no new dependency.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scrubbedGitEnv } from "./lib/scrubbed-git-env.mjs";

export const MIGRATIONS_DIR = "supabase/migrations/";

/** Edited, deleted or renamed migration files in `git diff --name-status --no-renames` output. */
export function findEditedMigrations(nameStatus) {
  const edited = [];
  for (const line of String(nameStatus).split("\n")) {
    const m = /^([A-Z])\d*\t(.+)$/.exec(line.trim());
    if (!m) continue;
    const [, status, file] = m;
    if (status !== "A" && file.startsWith(MIGRATIONS_DIR)) edited.push({ status, file });
  }
  return edited;
}

const git = (args, cwd) =>
  spawnSync("git", ["-c", "core.quotePath=false", ...args], { encoding: "utf8", env: scrubbedGitEnv(), cwd });

export function main(argv, cwd = process.cwd()) {
  const bi = argv.indexOf("--base");
  const refs = bi >= 0 ? [argv[bi + 1]] : ["origin/main", "main"];
  const ok = (r) => r && git(["rev-parse", "--verify", "-q", `${r}^{commit}`], cwd).status === 0;
  const base = refs.find(ok);
  if (!base) {
    console.error(`check-migrations-immutable: could not resolve a base ref (${refs.join(", ")}).`);
    return 2;
  }
  const mb = git(["merge-base", base, "HEAD"], cwd);
  if (mb.status !== 0) {
    console.error(`check-migrations-immutable: no merge base between ${base} and HEAD.`);
    return 2;
  }
  const diff = git(["diff", "--name-status", "--no-renames", mb.stdout.trim(), "HEAD", "--", MIGRATIONS_DIR], cwd);
  if (diff.status !== 0) {
    console.error(`check-migrations-immutable: git diff failed: ${diff.stderr}`);
    return 2;
  }
  const edited = findEditedMigrations(diff.stdout);
  for (const e of edited) {
    console.log(`::error file=${e.file}::migration already on ${base} was ${e.status === "D" ? "deleted or renamed" : "edited"}; add a new migration instead`);
  }
  console.log(`check-migrations-immutable: ${edited.length} changed migration(s) already on ${base}.`);
  return edited.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
