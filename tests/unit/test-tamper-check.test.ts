import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scrubbedGitEnv } from "../../scripts/lib/scrubbed-git-env.mjs";
import { TAMPER_MODE, formatHit, isTestFile, parseTrailers, scanDiff } from "../../scripts/test-tamper-check.mjs";

/** Diff of `file`: `lines` ("-" or "+" prefixed) form the hunk at line 10; each extra [at, lines] is a hunk. */
const diffOf = (file: string, lines: string[], ...more: [number, string[]][]) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n` +
  ([[10, lines], ...more] as [number, string[]][]).map(([at, l]) => `@@ -${at} +${at} @@\n${l.join("\n")}\n`).join("");
const SPEC = "src/a.spec.ts";
const e = (m: string, s = "x") => `  expect(${s}).${m};`;
const sw = (before: string, after: string, s = "x", t = s) => diffOf(SPEC, ["-" + e(before, s), "+" + e(after, t)]);
const D = "src/gone.spec.ts";
const rm = diffOf(SPEC, ["-" + e("toBe(1)")]);

const CASES: [string, string, string[]][] = [
  ["removed assertion, nothing added", rm, ["assertion-removed"]],
  ["replaced assertion (same count)", sw("toBe(1)", "toBe(1)", "a", "c"), []],
  ["commented out assertion removed", diffOf(SPEC, ["-  // expect(a).toBe(1);"]), []],
  ["toEqual to toBeDefined", sw("toEqual(5)", "toBeDefined()"), ["loosened"]],
  ["toBe to not.toBeNull", sw("toBe(1)", "not.toBeNull()"), ["loosened"]],
  ["number to expect.any(Number)", sw("toEqual(3)", "toEqual(expect.any(Number))"), ["loosened"]],
  ["toBeCloseTo 4 to 1", sw("toBeCloseTo(1.5, 4)", "toBeCloseTo(1.5, 1)"), ["precision-loosened"]],
  [".resolves.toBe to toBeDefined", sw("resolves.toBe(1)", "resolves.toBeDefined()"), ["loosened"]],
  ["subject swap and loosened", sw("toBe(12.5)", "toBeDefined()", "total", "other"), ["loosened"]],
  ["toBeDefined to toBe(3) is stricter", sw("toBeDefined()", "toBe(3)"), []],
  [
    "two removed, one added is one hit",
    diffOf(SPEC, ["-" + e("toBe(1)", "a"), "-" + e("toBe(2)", "b"), "+" + e("toBe(3)", "a")]),
    ["assertion-removed"],
  ],
  [
    "skip, only, xit, todo added",
    diffOf(SPEC, ['+  it.skip("a", f);', '+  describe.only("b");', '+  xit("c");', '+  it.todo("d");']),
    Array(4).fill("skip-added"),
  ],
  [
    "ts-ignore and eslint-disable added",
    diffOf(SPEC, ["+  // @ts-ignore", "+  // eslint-disable-next-line"]),
    Array(2).fill("suppression-added"),
  ],
  [
    "tamper-ok on another added line of the hunk",
    diffOf(SPEC, ["-" + e("toEqual(1)"), "+" + e("toBeTruthy()"), "+  // tamper-ok: no"]),
    ["loosened"],
  ],
  [
    "tamper-ok in a different hunk",
    diffOf(SPEC, ["-" + e("toEqual(1)"), "+" + e("toBeTruthy()")], [30, ["+  g(); // tamper-ok: n"]]),
    ["loosened"],
  ],
  [
    "assertion moved to another hunk",
    diffOf(SPEC, ["-" + e("toBe(1)", "a")], [40, ["+" + e("toBe(1)", "b")]]),
    [],
  ],
  ["removed import assert", diffOf(SPEC, ['-import assert from "node:assert";']), []],
  ["removed assert.equal(", diffOf(SPEC, ["-  assert.equal(a, 1);"]), ["assertion-removed"]],
  ["removed expect( in docs", diffOf("docs/x.md", ["-Use expect(total) here."]), []],
  ["removed expect( in non test source", diffOf("src/a.ts", ["-" + e("toBe(1)")]), []],
];

describe("test-tamper-check scanDiff", () => {
  it("runs report only (dark)", () => {
    expect(TAMPER_MODE).toBe("dark");
  });

  it("knows which files are tests", () => {
    expect(["a.spec.ts", "m/__tests__/q.ts", "s/a.self-test.mjs", "tests/unit/a.test.ts", "a.ts"].map(isTestFile)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  it("reads Test-Change trailers", () => {
    expect(parseTrailers("fix: x\n\nTest-Change: replaced by b\nOther: y\n")).toEqual(["replaced by b"]);
  });

  it.each(CASES)("%s", (_name, diff, want) => {
    expect(scanDiff(diff).hits.map((h) => h.kind)).toEqual(want);
  });

  it("a hit carries its file and hunk line", () => {
    const at = scanDiff(rm).hits[0];
    expect([at?.file, at?.line]).toEqual([SPEC, 10]);
  });

  it("tamper-ok on the added line suppresses and prints the reason", () => {
    const ok = scanDiff(diffOf(SPEC, ["-" + e("toEqual(1)"), "+" + e("toBeTruthy()") + " // tamper-ok: fixture"]));
    expect([ok.hits.length, ok.allowed.map((a) => a.reason)]).toEqual([0, ["fixture"]]);
  });

  it("a removal is allowed by tamper-ok on an added line of its hunk", () => {
    const ok = scanDiff(diffOf(SPEC, ["-" + e("toBe(1)"), "+  go(); // tamper-ok: moved"]));
    expect([ok.hits.length, ok.allowed.length]).toEqual([0, 1]);
  });

  it("a deleted test file is one hit, and a Test-Change trailer allows it", () => {
    const del =
      `diff --git a/${D} b/${D}\ndeleted file mode 100644\nindex 1111111..0000000\n` +
      `--- a/${D}\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-expect(1).toBe(1);\n-x;\n`;
    expect(scanDiff(del).hits.map((h) => h.kind)).toEqual(["file-deleted"]);
    const allowed = scanDiff(del, { trailers: ["replaced by x"] });
    expect([allowed.hits.length, allowed.allowed[0]?.reason]).toEqual([0, "replaced by x"]);
  });

  it("formats a hit as a CI warning annotation or plain text", () => {
    const hit = { kind: "loosened", file: "a.spec.ts", line: 3, before: "toBe(1)", after: "toBeDefined()" };
    expect(formatHit(hit, true)).toBe("::warning file=a.spec.ts,line=3::test-tamper loosened: toBe(1) => toBeDefined()");
    expect(formatHit(hit, false)).toBe("TAMPER  loosened  a.spec.ts:3  toBe(1) => toBeDefined()");
  });
});

describe("test-tamper-check CLI against a planted repository", () => {
  it("exits 0 with hits, and a Test-Change trailer allows a delete", () => {
    const sh = (dir: string, ...a: string[]) => {
      const id = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
      const r = spawnSync("git", [...id, "-c", "core.hooksPath=", ...a], {
        cwd: dir,
        encoding: "utf8",
        env: scrubbedGitEnv(),
      });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "tamper-")));
    try {
      sh(dir, "init", "-q", "-b", "main");
      // A hook's GIT_* variables must not leak in: the planted repository has to be its own top level.
      expect(sh(dir, "rev-parse", "--show-toplevel").toLowerCase()).toBe(dir.replace(/\\/g, "/").toLowerCase());
      const write = (rel: string, text: string) => {
        mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        writeFileSync(path.join(dir, rel), text);
      };
      const commit = (msg: string) => (sh(dir, "add", "."), sh(dir, "commit", "-q", "-m", msg));
      write(SPEC, "expect(1).toBe(1);\n");
      write(D, "expect(2).toBe(2);\n");
      commit("init");
      const script = path.resolve("scripts/test-tamper-check.mjs");
      const run = () =>
        spawnSync(process.execPath, [script, "--base", "main"], {
          cwd: dir,
          encoding: "utf8",
          env: { ...scrubbedGitEnv(), GITHUB_ACTIONS: "" },
        });
      sh(dir, "checkout", "-q", "-b", "fix/x");
      write(SPEC, "// nothing\n");
      sh(dir, "rm", "-q", D);
      commit("fix: x");
      const bad = run();
      expect(bad.status).toBe(0);
      expect(bad.stdout).toMatch(/^TAMPER {2}assertion-removed {2}src\//m);
      expect(bad.stdout).toMatch(/^TAMPER {2}file-deleted {2}src\//m);
      sh(dir, "commit", "-q", "--allow-empty", "-m", "fix: y\n\nTest-Change: replaced by b.spec.ts");
      const out = run().stdout;
      expect(out).toMatch(/^allowed file-deleted .*replaced by b\.spec\.ts/m);
      expect(out).toMatch(/1 hit\(s\), 1 allowed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
