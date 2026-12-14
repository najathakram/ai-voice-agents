import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper without types
import { checkAgent, checkMerge, contextShare, mergeTarget } from "../../scripts/lib/lead-rules.mjs";

const SHA = "a".repeat(40);

describe("checkAgent", () => {
  it("refuses an agent with no model", () => {
    expect(checkAgent({ prompt: "ponytail build" })).toMatch(/Name a model/);
  });
  it("refuses a code agent whose brief has no ponytail line", () => {
    expect(checkAgent({ model: "sonnet", prompt: "build it" })).toMatch(/ponytail/);
  });
  it("allows a code agent with a model and a ponytail line", () => {
    expect(checkAgent({ model: "opus", prompt: "Use ponytail-review as the checklist" })).toBeNull();
  });
  it("allows a read-only agent without a ponytail line, and a fork without a model", () => {
    expect(checkAgent({ model: "haiku", subagent_type: "Explore", prompt: "find X" })).toBeNull();
    expect(checkAgent({ subagent_type: "fork", prompt: "go" })).toBeNull();
  });
});

describe("mergeTarget and checkMerge", () => {
  it("ignores commands that are not a merge", () => {
    expect(mergeTarget("gh pr view 22")).toBeNull();
  });
  it("refuses a merge without the head sha", () => {
    expect(checkMerge(mergeTarget("gh pr merge 22 --merge"), [])).toMatch(/--match-head-commit/);
  });
  it("refuses a merge while a check is pending or failing, and names it", () => {
    const t = mergeTarget(`cd x; gh pr merge 22 --merge --match-head-commit ${SHA} && echo ok`);
    expect(t).toEqual({ pr: "22", sha: SHA });
    expect(checkMerge(t, [{ name: "verify", bucket: "pass" }, { name: "e2e (desktop)", bucket: "pending" }])).toMatch(/e2e \(desktop\) \(pending\)/);
    expect(checkMerge(t, [])).toMatch(/no CI checks/);
  });
  it.each([
    ["gh pr merge --squash 24", "24"],
    ["gh pr merge 24 --merge", "24"],
    ["gh pr merge https://github.com/o/r/pull/24 --merge", "https://github.com/o/r/pull/24"],
    ["gh pr merge -R owner/repo 24", "24"],
    ["gh pr merge --repo owner/repo 24", "24"],
    ["GH_REPO=o/r gh pr merge 24", "24"],
    ["A=1 B=2 gh pr merge 24 --merge", "24"],
    ["cd x && gh pr merge --match-head-commit " + SHA + " 24", "24"],
  ])("finds the PR in %s", (cmd, pr) => {
    expect(mergeTarget(cmd)).toMatchObject({ pr });
  });
  it("reads the head sha whatever the flag order", () => {
    expect(mergeTarget(`gh pr merge --match-head-commit ${SHA} 24`)).toEqual({ pr: "24", sha: SHA });
  });
  it("does not match the phrase inside a commit message or other text", () => {
    expect(mergeTarget('git commit -m "docs: gh pr merge 24 needs a sha"')).toBeNull();
    expect(mergeTarget("echo gh pr merge 24")).toBeNull();
  });
  it("allows a merge when every check passed or was skipped", () => {
    const t = mergeTarget(`gh pr merge 7 --match-head-commit=${SHA}`);
    expect(checkMerge(t, [{ name: "verify", bucket: "pass" }, { name: "x", bucket: "skipping" }])).toBeNull();
  });
});

describe("contextShare", () => {
  it("reads the last usage record and ignores a cut first line", () => {
    const old = JSON.stringify({ message: { usage: { input_tokens: 1, cache_read_input_tokens: 1 } } });
    const last = JSON.stringify({ message: { usage: { input_tokens: 1000, cache_creation_input_tokens: 9000, cache_read_input_tokens: 350000, output_tokens: 5 } } });
    expect(contextShare(`"usage" cut{\n${old}\n${last}\n{"type":"user"}`, 400000)).toBeCloseTo(0.9);
  });
  it("returns null when there is no usage record", () => {
    expect(contextShare('{"type":"user"}', 400000)).toBeNull();
  });
});
