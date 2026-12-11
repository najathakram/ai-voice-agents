import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { judge } from "../../scripts/audit-gate.mjs";
import { findEditedMigrations, main as checkMigrations } from "../../scripts/check-migrations-immutable.mjs";
import { scrubbedGitEnv } from "../../scripts/lib/scrubbed-git-env.mjs";

describe("scrubbedGitEnv", () => {
  it("drops every GIT_ variable and keeps the rest", () => {
    expect(scrubbedGitEnv({ GIT_DIR: "x", GIT_CONFIG_COUNT: "1", PATH: "p", gitlike: "y" })).toEqual({
      PATH: "p",
      gitlike: "y",
    });
  });
});

describe("audit gate judge", () => {
  const report = (v: object) => JSON.stringify({ metadata: { vulnerabilities: v } });
  it("passes with nothing high or critical", () => {
    expect(judge(report({ low: 2, moderate: 3, high: 0, critical: 0 })).status).toBe("pass");
  });
  it("fails on a high or a critical advisory", () => {
    expect(judge(report({ high: 1, critical: 0 })).status).toBe("fail");
    expect(judge(report({ high: 0, critical: 1 })).status).toBe("fail");
  });
  it("treats an unreadable answer (registry outage) as unavailable, not as a finding", () => {
    expect(judge("").status).toBe("unavailable");
    expect(judge("<html>502 Bad Gateway</html>").status).toBe("unavailable");
    expect(judge(JSON.stringify({ error: { code: "ERR_PNPM_AUDIT_BAD_RESPONSE" } })).status).toBe("unavailable");
  });
});

describe("findEditedMigrations", () => {
  it("flags modified and deleted migrations, passes added ones and other paths", () => {
    const out = [
      "A\tsupabase/migrations/0900_new.sql",
      "M\tsupabase/migrations/0100_tenancy.sql",
      "D\tsupabase/migrations/0200_calls.sql",
      "M\tsrc/app/page.tsx",
    ].join("\n");
    expect(findEditedMigrations(out)).toEqual([
      { status: "M", file: "supabase/migrations/0100_tenancy.sql" },
      { status: "D", file: "supabase/migrations/0200_calls.sql" },
    ]);
  });
});

describe("check-migrations-immutable against a planted repository", () => {
  it("passes a new migration, fails an edited one, exits 2 for an unknown base", () => {
    const sh = (dir: string, ...a: string[]) => {
      const id = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
      const r = spawnSync("git", [...id, "-c", "core.hooksPath=", ...a], { cwd: dir, encoding: "utf8", env: scrubbedGitEnv() });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    };
    const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "mig-")));
    try {
      const write = (rel: string, text: string) => {
        mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        writeFileSync(path.join(dir, rel), text);
      };
      sh(dir, "init", "-q", "-b", "main");
      write("supabase/migrations/0100_a.sql", "select 1;\n");
      sh(dir, "add", ".");
      sh(dir, "commit", "-q", "-m", "init");
      sh(dir, "checkout", "-q", "-b", "feat");
      write("supabase/migrations/0200_b.sql", "select 2;\n");
      sh(dir, "add", ".");
      sh(dir, "commit", "-q", "-m", "add");
      expect(checkMigrations(["--base", "main"], dir)).toBe(0);
      write("supabase/migrations/0100_a.sql", "select 99;\n");
      sh(dir, "add", ".");
      sh(dir, "commit", "-q", "-m", "edit applied migration");
      expect(checkMigrations(["--base", "main"], dir)).toBe(1);
      expect(checkMigrations(["--base", "no-such-ref"], dir)).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
