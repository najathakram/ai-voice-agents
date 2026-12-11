# S6 build notes (lead rules for this build; they override the brief files where they differ)

Worktree `C:\ClaudeCode\ai-voice-agents\.claude\worktrees\s6`, branch `feat/s6` from main 4d04470. Another builder may work
in the same folder at the same time on a disjoint brief. Touch only the files your brief owns.

1. Migrations use timestamps 20261212040000 to 20261212049999 only:
   B1 `20261212040100_settings.sql`, B2 `20261212040200_team.sql`, B3 `20261212040300_pause.sql`,
   B4 `20261212040400_platform_admin.sql`, B5 `20261212040500_calls_export.sql`, B7 `20261212040700_pilot_review.sql`,
   B8 (later) `20261212040800_google_oauth.sql`. New migration files only; never edit an existing one.
2. pgTAP files: `supabase/tests/database/007_s6_settings.test.sql`, `008_s6_team`, `009_s6_pause`,
   `010_s6_platform_admin`, `011_s6_calls_export`, `012_s6_pilot_review`, (B8) `013_s6_google_oauth`. Follow the style of
   `001_tenancy_rls.test.sql` and `006_measurement.test.sql` (claims set with `set_config('request.jwt.claims', ...)`).
3. The laptop is CPU bound. Run ONLY `corepack pnpm lint`, `corepack pnpm typecheck` and the unit tests you touch
   (`corepack pnpm vitest run --project unit <files>`). Do NOT start Supabase, Docker, integration, pgTAP or Playwright.
   Write the integration, pgTAP and e2e tests anyway: CI runs them and is the judge. Because you cannot run them, read
   your SQL twice against the existing migrations' helpers (`private.write_audit`, `private.has_role`, `private.is_member`).
   "Red first" for tests you cannot run: state in your report why each would fail at 4d04470 (missing RPC, route, column).
4. Never edit `supabase/config.jsonc` or any `.env*` file (they are never committed). Config the decision asks for
   (TOTP enroll and verify on, otp_expiry 86400, email templates) goes into `docs/09-operations.md` under a heading
   "S6 hosting configuration" as instructions for the lead; email template HTML may live in `supabase/templates/`.
   Tests must not depend on that config.
5. Do not commit, stash, switch branches or push. The lead commits by path after review.
6. Product name in shipped copy is "oiee". Shipped copy: plain, sentence case, no en or em dashes.
7. Typecheck errors in files another brief owns are not yours; say so in the report. Your own files must be clean.
8. There is no generated database types file; Supabase calls are untyped. Parse RPC results with Zod as the existing
   modules do (see `src/modules/customers/actions.ts`, `src/modules/scheduling/actions.ts`).
9. Update `.claude/code-map/` entries for the files you touch (surgically, rows ≤ 200 B, INDEX ≤ 20 KB) and add a lesson
   only if you hit a surprising failure; run `node scripts/validate-code-map.mjs` and `node scripts/validate-lessons.mjs`.
10. Report (≤ 250 words): files changed, commands run with exit codes, tests written (which run locally, which only in CI),
    anything you could not verify, and any deviation from the brief with its reason.
