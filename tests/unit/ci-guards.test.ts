import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { judge, main } from "../../scripts/audit-gate.mjs";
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

describe("audit gate", () => {
  const report = (v: object) => JSON.stringify({ metadata: { vulnerabilities: v } });
  const answer = (stdout: string, errorCode?: string) => () => ({ stdout, errorCode });
  const quiet = () => vi.spyOn(console, "log").mockImplementation(() => undefined);

  it("passes with nothing high or critical", () => {
    expect(judge(report({ low: 2, moderate: 3, high: 0, critical: 0 })).status).toBe("pass");
    quiet();
    expect(main(answer(report({ high: 0, critical: 0 })))).toBe(0);
  });
  it("fails on a high or a critical advisory", () => {
    quiet();
    expect(main(answer(report({ high: 1, critical: 0 })))).toBe(1);
    expect(main(answer(report({ high: 0, critical: 1 })))).toBe(1);
  });
  it("a known network code warns and passes, after one retry", () => {
    quiet();
    const run = vi.fn(answer(JSON.stringify({ error: { code: "ECONNREFUSED" } })));
    expect(main(run)).toBe(0);
    expect(run).toHaveBeenCalledTimes(2);
    expect(main(answer("", "ETIMEDOUT"))).toBe(0);
    expect(main(answer(JSON.stringify({ error: { code: "ERR_PNPM_AUDIT_BAD_RESPONSE", message: "responded with 503" } })))).toBe(0);
  });
  it("a retry that succeeds is judged on the second answer", () => {
    quiet();
    const run = vi
      .fn()
      .mockReturnValueOnce({ stdout: JSON.stringify({ error: { code: "ECONNRESET" } }) })
      .mockReturnValueOnce({ stdout: report({ high: 2, critical: 0 }) });
    expect(main(run)).toBe(1);
  });
  it("fails closed on a non network error, garbage, empty output or a spawn error", () => {
    quiet();
    expect(main(answer(JSON.stringify({ error: { code: "ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY" } })))).toBe(2);
    expect(main(answer(JSON.stringify({ error: { code: "ERR_PNPM_AUDIT_BAD_RESPONSE", message: "responded with 404" } })))).toBe(2);
    expect(main(answer("<html>nope</html>"))).toBe(2);
    expect(main(answer(""))).toBe(2);
    expect(main(answer("", "ENOENT"))).toBe(2);
    expect(main(answer("{}"))).toBe(2);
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

describe("the page stamp guard (Q76)", () => {
  const files = (readdirSync("src", { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => path.join("src", f).replaceAll("\\", "/"));
  const text = (f: string) => readFileSync(f, "utf8");

  // One entry per use: `file#function`, the nearest exported function before the call. A second use in an allowed file
  // (a new action that copies the call and skips the stamp) is a new entry, so the pinned list below changes.
  const noPageCheckUses = (file: string, src: string): string[] => {
    const names = [...src.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)].map((m) => ({ at: m.index ?? 0, name: m[1] }));
    return [...src.matchAll(/requireRoleNoPageCheck\(/g)].map((m) => {
      const owner = names.filter((n) => n.at < (m.index ?? 0)).pop();
      return `${file}#${owner?.name ?? "?"}`;
    });
  };

  it("the no-page-check scan names each function, so a second use in an allowed file is caught", () => {
    const planted = [
      "export async function a() { await requireRoleNoPageCheck(ANY); }",
      "export async function b() { await requireRoleNoPageCheck(ANY); }",
    ].join("\n");
    expect(noPageCheckUses("src/x.ts", planted)).toEqual(["src/x.ts#a", "src/x.ts#b"]);
  });

  it("every form that posts to the Google start route sends the page stamp (Q98)", () => {
    const forms = files.filter((f) => text(f).includes('action="/api/integrations/google/start"'));
    expect(forms.length).toBeGreaterThanOrEqual(2);
    expect(forms.filter((f) => !text(f).includes('name="tenantId"'))).toEqual([]);
  });

  it("requireRoleNoPageCheck is used only by the 7 allowed functions, and no database call takes its p_tenant_id from the sent id", () => {
    const users = files
      .filter((f) => f !== "src/modules/tenancy/context.ts")
      .flatMap((f) => noPageCheckUses(f, text(f)))
      .sort();
    expect(users).toEqual([
      "src/app/api/exports/calls/route.ts#GET",
      "src/app/api/exports/customers/route.ts#GET",
      "src/modules/calls/recording-actions.ts#renewRecordingLink",
      "src/modules/customers/actions.ts#findCustomers",
      "src/modules/measurement/actions.ts#recordSignalAction",
      "src/modules/notifications/bell.ts#loadBellData",
      "src/modules/scheduling/actions.ts#countBookedVisits",
    ]);
    // The sent id is only compared; every rpc keeps taking the open business from the verified session.
    expect(files.filter((f) => /\brequireRole\(/.test(text(f)) && /p_tenant_id:\s*(?:input|v|parsed\.data|raw)\.tenantId/.test(text(f)))).toEqual([]);
  });
});
