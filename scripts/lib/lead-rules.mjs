/**
 * Owner rules turned into checks (P41, 2026-12-12). Pure functions; the hook .claude/hooks/lead-rules.mjs wires them.
 *   checkAgent    every subagent names a model; one that writes or reviews code works in ponytail mode.
 *   checkMerge    `gh pr merge` carries --match-head-commit and every CI check has passed.
 *   contextShare  how full the session's context is, from the transcript's last usage record.
 */

// Agents that only read or fetch: no ponytail line needed.
const READ_ONLY_AGENTS = new Set(["Explore", "web-fetch", "claude-code-guide", "inventory-worker", "statusline-setup"]);

export function checkAgent(input = {}) {
  const type = input.subagent_type || "general-purpose";
  if (type === "fork") return null; // a fork inherits the session's model by design
  if (!input.model) return "Name a model for every agent (Opus judges, Sonnet builds, Haiku mechanics): owner rule 2026-12-11.";
  if (!READ_ONLY_AGENTS.has(type) && !/ponytail/i.test(input.prompt || ""))
    return "Add a ponytail line to the brief (builders: invoke ponytail:ponytail; reviewers: use ponytail-review as the checklist): owner rule 2026-12-12.";
  return null;
}

// Matches `gh pr merge` only at a command start (not inside a commit message), flags in any order.
const VALUE_FLAGS = new Set(["-R", "--repo", "-b", "--body", "-t", "--subject", "-F", "--body-file", "-A", "--author-email", "--match-head-commit"]);
export function mergeTarget(command = "") {
  const m = /(?:^|[;&|(\n])\s*(?:[A-Za-z_]\w*=\S*\s+)*gh\s+pr\s+merge\b([^;&|\n]*)/.exec(command);
  if (!m) return null;
  const sha = /--match-head-commit[\s=]+([0-9a-f]{40})\b/.exec(m[1]);
  const words = m[1].trim().split(/\s+/);
  let pr = null;
  for (let i = 0; i < words.length && !pr; i++) {
    if (VALUE_FLAGS.has(words[i])) i++;
    else if (/^(\d+|https?:\/\/\S+\/pull\/\d+)$/.test(words[i])) pr = words[i];
  }
  return pr ? { pr, sha: sha ? sha[1] : null } : null;
}

// checks: the array from `gh pr checks <n> --json name,bucket`.
export function checkMerge(target, checks) {
  if (!target.sha) return `Merge PR ${target.pr} with --match-head-commit <full 40-char sha>, so a later push cannot slip in.`;
  if (!Array.isArray(checks) || checks.length === 0) return `PR ${target.pr} has no CI checks to show green; merge only on green CI.`;
  const notGreen = checks.filter((c) => c.bucket !== "pass" && c.bucket !== "skipping");
  return notGreen.length ? `PR ${target.pr} is not green: ${notGreen.map((c) => `${c.name} (${c.bucket})`).join(", ")}. Merge only on green CI.` : null;
}

// text: the tail of a session transcript (JSONL). Returns 0..1, or null when no usage record is found.
export function contextShare(text, windowTokens) {
  const lines = String(text).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    try {
      const u = JSON.parse(lines[i])?.message?.usage;
      if (!u) continue;
      const used = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      return used / windowTokens;
    } catch { /* a cut first line or a non-JSON line */ }
  }
  return null;
}
