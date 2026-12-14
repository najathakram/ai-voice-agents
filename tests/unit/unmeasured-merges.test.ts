import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runGit, unmeasuredMerges } from "../../scripts/lib/unmeasured-merges.mjs";

const METRICS = "factory/metrics.jsonl";
// A git hook runs with GIT_DIR and friends set, and `-C` does not override them: every child gets no GIT_* variable.
const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
for (const k of Object.keys(cleanEnv)) if (k.startsWith("GIT_")) delete cleanEnv[k];
let root = "";
const git = (...args: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: cleanEnv,
  });
let n = 0;
const commit = (file: string, message: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), `${message} ${++n}\n`, { flag: "a" });
  git("add", file);
  git("commit", "-m", message);
};
// A branch off the current main with one commit that changes `file`, merged with a merge commit.
const mergeBranch = (name: string, file: string) => {
  git("checkout", "-b", name);
  commit(file, `work on ${name}`);
  git("checkout", "main");
  git("merge", "--no-ff", "-m", `Merge ${name}`, name);
};

// Git children are slow under a parallel run: build the starting repo once and copy it for each case.
let template = "";
beforeAll(() => {
  template = mkdtempSync(path.join(tmpdir(), "unmeasured-merges-template-"));
  root = template;
  git("init", "-b", "main");
  commit(METRICS, "first row");
}, 30_000); // the same bound as the cases below
afterAll(() => rmSync(template, { recursive: true, force: true }));
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "unmeasured-merges-"));
  cpSync(template, root, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("unmeasuredMerges", { timeout: 30_000 }, () => {
  it("does not report a merge whose branch added a metrics row", () => {
    git("checkout", "-b", "feat");
    commit("src/a.ts", "code");
    commit(METRICS, "row for the work");
    git("checkout", "main");
    git("merge", "--no-ff", "-m", "Merge feat", "feat");
    expect(unmeasuredMerges(root)).toEqual([]);
  });

  it("reports a merge whose branch did not touch the metrics file", () => {
    mergeBranch("feat", "src/a.ts");
    expect(unmeasuredMerges(root).map((l) => l.replace(/^\w+ /, ""))).toEqual(["Merge feat"]);
  });

  it("keeps today's rule: a later metrics row on a branch forked after an older merge clears that merge too", () => {
    mergeBranch("one", "src/a.ts");
    mergeBranch("two", METRICS);
    expect(unmeasuredMerges(root)).toEqual([]);
  });

  it("keeps today's rule: a later unrelated metrics commit on main clears older merges", () => {
    mergeBranch("one", "src/a.ts");
    commit(METRICS, "row for one");
    expect(unmeasuredMerges(root)).toEqual([]);
  });

  it("reports only the merge that did not carry a row when a later merge did and forked before the first", () => {
    git("checkout", "-b", "late");
    commit(METRICS, "row for late");
    git("checkout", "main");
    mergeBranch("plain", "src/a.ts");
    git("merge", "--no-ff", "-m", "Merge late", "late");
    expect(unmeasuredMerges(root).map((l) => l.replace(/^\w+ /, ""))).toEqual(["Merge plain"]);
  });

  it("reports nothing when no merge came after the last metrics change", () => {
    commit("src/a.ts", "code");
    expect(unmeasuredMerges(root)).toEqual([]);
    mergeBranch("feat", "src/b.ts");
    commit(METRICS, "row after the merge");
    expect(unmeasuredMerges(root)).toEqual([]);
  });

  it("reports a merge whose branch only deletes a metrics row", () => {
    git("checkout", "-b", "feat");
    writeFileSync(path.join(root, METRICS), "");
    git("add", METRICS);
    git("commit", "-m", "drop the row");
    git("checkout", "main");
    git("merge", "--no-ff", "-m", "Merge feat", "feat");
    expect(unmeasuredMerges(root).map((l) => l.replace(/^\w+ /, ""))).toEqual(["Merge feat"]);
  });

  it("reports a merge whose branch only rewrites a metrics row", () => {
    git("checkout", "-b", "feat");
    writeFileSync(path.join(root, METRICS), "reworded row\n");
    git("add", METRICS);
    git("commit", "-m", "reword the row");
    git("checkout", "main");
    git("merge", "--no-ff", "-m", "Merge feat", "feat");
    expect(unmeasuredMerges(root).map((l) => l.replace(/^\w+ /, ""))).toEqual(["Merge feat"]);
  });

  it("uses a fixed number of git processes however many merges there are", () => {
    for (let i = 0; i < 4; i++) mergeBranch(`b${i}`, `src/f${i}.ts`);
    let calls = 0;
    const counting = (r: string, args: string[]) => {
      calls++;
      return runGit(r, args);
    };
    expect(unmeasuredMerges(root, METRICS, counting)).toHaveLength(4);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(2);
  });

  it("the hook reports, with exit 2, a merge check that cannot load", () => {
    git("checkout", "-b", "feat");
    commit("src/a.ts", "code");
    git("checkout", "main");
    git("merge", "--no-ff", "-m", "Merge feat", "feat");
    mkdirSync(path.join(root, ".claude", "code-map"), { recursive: true });
    mkdirSync(path.join(root, ".claude", "hooks"), { recursive: true });
    writeFileSync(path.join(root, "factory", "process.json"), JSON.stringify({ integrationBranch: "main" }));
    copyFileSync(path.resolve(__dirname, "../../.claude/hooks/docs-sync.mjs"), path.join(root, ".claude", "hooks", "docs-sync.mjs"));
    const r = spawnSync("node", [path.join(root, ".claude", "hooks", "docs-sync.mjs")], { input: JSON.stringify({ cwd: root }), encoding: "utf8", env: { ...cleanEnv, CLAUDE_PROJECT_DIR: root } });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("merge check could not run");
  });

  it("ignores a GIT_DIR inherited from a git hook and leaves that repository alone", () => {
    const decoy = mkdtempSync(path.join(tmpdir(), "decoy-repo-"));
    const dg = (...a: string[]) => execFileSync("git", ["-C", decoy, ...a], { encoding: "utf8", env: cleanEnv }).trim();
    try {
      dg("init", "-b", "main");
      const snapshot = () => [dg("symbolic-ref", "HEAD"), dg("for-each-ref"), dg("branch", "--list"), readFileSync(path.join(decoy, ".git", "config"), "utf8")];
      const before = snapshot();
      mergeBranch("feat", "src/a.ts");
      const saved = process.env.GIT_DIR;
      process.env.GIT_DIR = path.join(decoy, ".git");
      try {
        expect(unmeasuredMerges(root).map((l) => l.replace(/^\w+ /, ""))).toEqual(["Merge feat"]);
      } finally {
        if (saved === undefined) delete process.env.GIT_DIR;
        else process.env.GIT_DIR = saved;
      }
      expect(snapshot()).toEqual(before);
    } finally {
      rmSync(decoy, { recursive: true, force: true });
    }
  });
});
