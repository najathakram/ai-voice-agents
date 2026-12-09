#!/usr/bin/env bash
# Read-only capability check. Does not install, start services, read env values or push.
set -u
printf 'Repository bootstrap preflight\n'
for tool in git node pnpm docker claude; do
  if command -v "$tool" >/dev/null 2>&1; then
    printf '%s: ' "$tool"
    "$tool" --version 2>/dev/null | head -n 1 || true
  else
    printf '%s: not found\n' "$tool"
  fi
done
if command -v supabase >/dev/null 2>&1; then
  printf 'Supabase CLI: '; supabase --version 2>/dev/null | head -n 1 || true
else
  printf 'Supabase CLI: no global command (may be installed locally later)\n'
fi
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  printf 'Git root: '; git rev-parse --show-toplevel
  printf 'Git status (paths only):\n'; git status --short
  printf 'Current commit: '; git rev-parse --short HEAD 2>/dev/null || printf 'no commits\n'
else
  printf 'No Git worktree detected. Inspect parent paths before initializing.\n'
fi
for f in CLAUDE.md REPO-SETUP.md docs/13-srs.md docs/14-sds.md factory/TASKS.csv; do
  if [ -f "$f" ]; then printf 'Found %s\n' "$f"; else printf 'Missing %s\n' "$f"; fi
done
printf 'Preflight reports availability only, not readiness or provider authorization.\n'
