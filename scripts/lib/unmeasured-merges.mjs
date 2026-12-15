// Which merge commits still lack a measured row in factory/metrics.jsonl (used by .claude/hooks/docs-sync.mjs).
import { spawnSync } from "node:child_process";

// A git hook sets GIT_DIR and friends, and `-C` does not override them: always run git with every GIT_* variable removed.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

export const runGit = (root, args) =>
  spawnSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024, env: cleanEnv() });

// Merge commits newer than the last change to `file`, as "<short sha> <subject>" lines, newest first.
// A merge is measured when the commits it brought in ADDED lines to the file (first parent against the merge,
// added greater than removed); a merge that only deletes or rewrites rows is not. Two git processes whatever
// the number of merges. Merges into the integration branch must be real merge commits: a fast-forward after
// "merge main into the branch" shows another task's row as the branch's own and cannot be told apart.
export function unmeasuredMerges(root, file = "factory/metrics.jsonl", git = runGit, ref = "HEAD") {
  const last = git(root, ["log", "-1", "--format=%H", ref, "--", file]);
  const mSha = last.status === 0 ? last.stdout.trim() : "";
  if (!mSha) return [];
  const log = git(root, ["log", "--merges", "--full-history", "--sparse", "--diff-merges=first-parent", "--numstat", "--format=@%h %s", `${mSha}..${ref}`, "--", file]);
  if (log.status !== 0) return [];
  const out = [];
  let cur = null;
  const close = () => {
    if (cur && !(cur.added > cur.removed)) out.push(cur.line);
  };
  for (const l of log.stdout.split(/\r?\n/)) {
    if (l.startsWith("@")) {
      close();
      cur = { line: l.slice(1), added: 0, removed: 0 };
    } else if (cur) {
      const m = /^(\d+)\t(\d+)\t/.exec(l);
      if (m) {
        cur.added += Number(m[1]);
        cur.removed += Number(m[2]);
      }
    }
  }
  close();
  return out;
}
