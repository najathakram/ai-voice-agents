#!/usr/bin/env node
/**
 * Owner rules as hooks (P41, 2026-12-12). One script, chosen by hook_event_name; the checks live in scripts/lib/lead-rules.mjs.
 *   PreToolUse (Agent, Task)       refuse an agent with no model, or a code agent whose brief has no ponytail line.
 *   PreToolUse (Bash, PowerShell)  refuse `gh pr merge` without --match-head-commit or before every CI check passes.
 *   UserPromptSubmit               when the context passes 88%, tell the session to write its handoff and the next lead's
 *                                  prompt now: auto-compact fires at 92%, so the owner's "97%" can never be reached.
 * A failure inside the hook never blocks a session (exit 0). Wired in .claude/settings.json; tests/unit/lead-rules.test.ts.
 */
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const WINDOW = 400_000; // shortcut: fixed context window, upgrade when the session model's window changes
const WARN_AT = 0.88;

let input = {};
try { input = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { process.exit(0); }
const root = [process.env.CLAUDE_PROJECT_DIR, input.cwd, process.cwd()].find((d) => d && existsSync(path.join(d, "scripts", "lib", "lead-rules.mjs")));
if (!root) process.exit(0);

const deny = (reason) => {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
  process.exit(0);
};
const tail = (file, bytes = 256_000) => {
  const size = statSync(file).size;
  const fd = openSync(file, "r");
  const buf = Buffer.alloc(Math.min(size, bytes));
  readSync(fd, buf, 0, buf.length, size - buf.length);
  closeSync(fd);
  return buf.toString("utf8");
};

try {
  const rules = await import(pathToFileURL(path.join(root, "scripts", "lib", "lead-rules.mjs")).href);
  const tool = input.tool_name;
  if (input.hook_event_name === "PreToolUse" && (tool === "Agent" || tool === "Task")) {
    const reason = rules.checkAgent(input.tool_input);
    if (reason) deny(reason);
  } else if (input.hook_event_name === "PreToolUse" && (tool === "Bash" || tool === "PowerShell")) {
    const target = rules.mergeTarget(input.tool_input?.command);
    if (target) {
      let checks = [];
      if (target.sha) {
        try {
          checks = JSON.parse(execFileSync("gh", ["pr", "checks", target.pr, "--json", "name,bucket"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
        } catch (e) {
          // gh exits non-zero while checks fail or are pending, and still prints the JSON.
          try { checks = JSON.parse(e.stdout || "[]"); } catch { checks = []; }
        }
      }
      const reason = rules.checkMerge(target, checks);
      if (reason) deny(reason);
    }
  } else if (input.hook_event_name === "UserPromptSubmit" && input.transcript_path && existsSync(input.transcript_path)) {
    const share = rules.contextShare(tail(input.transcript_path), WINDOW);
    if (share !== null && share >= WARN_AT)
      console.log(`Context is at ${Math.round(share * 100)}%: write the handoff (.claude/handoffs/) and the next lead's prompt now, before auto-compact at 92% (owner rule 2026-12-12).`);
  }
} catch { /* a rule check never breaks a session */ }
process.exit(0);
