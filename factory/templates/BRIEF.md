# Brief: <task id> <title>

PHASE: <Build | Fix | Review> · LABEL: <short> · Model and effort: <set by the lead, never inherited>
Spawn as: `general-purpose` with the model and effort above (the named agent types force a private worktree on main and cannot enter the branch worktree, L-012).
Worktree: <path>, branch <name>, stack <name and ports>. Read `.claude/CONTEXT.md` first, then only what this brief names.

1. Goal: one paragraph, in the user's terms. What done looks like.
2. Reuse: what already exists (package, SDK, module) and must be used. What must not be rebuilt.
3. Rules that bind: the invariants, the product rules, the files you may change.
3a. Money, sign-in, tenancy or db item: the case list, written by Opus before the build (who is told, each status, retry, expiry, failure, an empty input, every caller of a shared reader and its page size). The builder tests every case on it (P43).
3b. Default rulings, so the builder does not stop to ask (P47): keep existing data rather than clear it; a rare but true duplicate notice is acceptable; a failed read shows the screen's own error state, never the app error page; follow the house lock order; stop and ask only on money or cross-tenant doubt.
4. Tests first: each one named, and seen failing before the change (paste the failing assertion).
5. Run only affected tests while building: `pnpm test:changed`, `pnpm test:e2e:changed`. The lead runs the full suite.
6. Never: commit, stash, push, switch branches, `git add -A`, stage `supabase/config.jsonc` or `.env.local`, edit `.claude/`.
7. Report to `<file>` and hand back at most 250 words: failing assertions, gates with counts, changed files, anything you could not do.
