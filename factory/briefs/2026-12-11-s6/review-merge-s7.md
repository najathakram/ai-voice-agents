VERDICT: PASS

Review of the hand-resolved conflicts in merge 3ab32be (parent 1 f54f314 = S6, parent 2 04a1f27 = main with S7). There is no follow-up commit: HEAD is 3ab32be. Read-only review. Nothing was committed.

Commands run (in the worktree, at 3ab32be):
- `corepack pnpm typecheck`: exit 0, no errors
- `corepack pnpm lint`: exit 0, no findings
- `node scripts/validate-code-map.mjs`: exit 0 (sizes within cap, row cap 200 B, INDEX 3303 B, CHANGELOG 24/30). Warns STALE SHA: mappedSha f54f314 != HEAD 3ab32be
- `corepack pnpm vitest run --project unit csv-export last7 settings-sections`: 3 files, 23/23 passed
- `corepack pnpm install --frozen-lockfile --offline --lockfile-only`: done, no change to the lockfile (git status clean)

## Checks

1. Both features present, nothing lost from either parent: PASS
   - Today `src/app/(app)/page.tsx`:
     - S6 PauseBanner in Suspense, inside the gap-6 wrapper (:112-115).
     - S7 imports DelayedNote, getTenantStatus and detailsStillComing (:8, :16, :17).
     - S7 `Promise.all([getToday, getTenantStatus])` (:69), `detailsPending` (:92), and `ScreenRefresh note={<DelayedNote/>}` (:122).
     - Every `-` line in `git diff ^1` and `^2` is a line the other side replaced. Nothing was dropped.
   - Calls `src/app/(app)/calls/page.tsx`:
     - S6: Last7Section and Last7Strip (:33-42, :78-82), ExportDialog (:91), the since filter (:56, :68-71, :89, :94-101, :113, :120), and `clockNow()` (:60).
     - S7: DetailsBadge in the table and the phone list (:173, :199), `Promise.all` with getTenantStatus (:63-66), and DelayedNote (:77).
     - Every `-` line against ^2 is S7 code that S6 superseded: the imports, `since` added to Search, listCalls args, `now`, filtered/baseParams, outcomeHref/chips with `since`.
   - `tests/unit/csv-export.test.ts:18`: `hasFullSnapshot: true` matches the required field that S7 added to CallListItem. Typecheck passes.
2. Status regions (L-015): PASS
   - ScreenRefresh renders a plain `<p>`, with no role or live region.
   - DelayedNote renders a plain `<p>` and is deliberately not a live region (its comment cites L-015).
   - Last7Strip has none. ExportDialog has `role="alert"` errors only, inside the dialog.
   - Today has one `role="status"` (TodayQueue toast wrapper, `src/components/today/today-queue.tsx:515`). PauseBanner has an always-mounted `aria-live="polite"` wrapper (`src/components/today/pause-banner.tsx:18`). That wrapper comes from S6 and was accepted in review-B3.md:24 (it is always mounted, so the L-015 failure mode does not apply). The merge added no region.
   - Calls list has zero status regions in parent 1, parent 2 and the merge. No region was lost. CallNoticeHost is only on `/calls/[id]`.
3. No duplicate fetch, and one clock: PASS
   - Today: getTenantStatus is called once (:69).
   - Calls: listCalls once and getTenantStatus once (:63-66), and loadLast7 once (:37, inside Last7Section, only for owner and manager).
   - Calls takes one clock reading, `now = clockNow()` (:60). The same `now` goes to listCalls (:64), ScreenRefresh (:77), Last7Section (:80), windowLine (:96) and `detailsStillComing(c, now)` (:173, :199). S7's own `new Date().getTime()` was removed.
4. Lockfile matches package.json: PASS
   - package.json has `papaparse` 5.7.1 (:52) and `@types/papaparse` 5.5.2 (:67). phonic and next-themes are gone, as on main.
   - pnpm-lock.yaml has papaparse at :44, :2901 and :6305, and @types/papaparse at :84, :1630 and :4886. It has no phonic and no next-themes entries.
   - The frozen-lockfile check passes. No source file imports either removed package.
5. provider-contracts cross-references: FAIL (minor; see findings)
   - The headings are right: §14 RECORDING COPY (S7) at :603 and §15 SUPABASE AUTH INVITES (S6 B2) at :624.
   - The S7 reference `src/app/api/jobs/recordings/route.ts:10-11` ("section 14", hosting limits) is correct.
   - Two S6 references still point at the old number, 14.
6. Code map: PASS
   - The validator passes: every row is at most 200 B.
   - INDEX keeps the S6 rows (Settings, Team, Pause, Measurement strip and CSV, Tenancy) and the S7 rows (API reconcile, recordings, ops; Phonic client and reconciled; Lib money, redact, html-escape; UI ops; DB S7; Scripts; CI guards).
   - CHANGELOG keeps all six S6 entries and both S7/cleanup entries. The ops.md, core.md, pause.md, team.md and settings.md area files all came through.
   - `factory/reuse-register.csv` keeps both sides. The CSV writer row and the 7 S7/cleanup rows are there, with no duplicate names.

## Findings

Blocker: none.

Major: none.

Minor:
1. Stale contract section number, S6 B2. `src/modules/team/mailer.ts:11` says "provider-contracts.md section 14", but the Supabase invites and sign-in links section is now section 15. Fix: change `section 14` to `section 15`.
2. Stale contract section number, S6 B2. `docs/09-operations.md:27` says "`provider-contracts.md` section 14" (for the 60 s per-address sign-in interval). Fix: change it to `section 15`.
3. `.claude/code-map/_meta.json` mappedSha is f54f314. The merge 3ab32be added S7 map content, so the validator reports STALE SHA. Fix: in the follow-up commit, set mappedSha to 3ab32be508c179f997991219d90dc2c72202d25a (or to that commit's SHA).
4. INDEX API row compression (`.claude/code-map/INDEX.md:6`): the row lost "(verify, inbox, after())", "POST/GET" and "owner/manager" for exports/calls, to fit the 200 B cap. The details remain in core.md, ops.md and measurement.md. No fix needed. It is noted so nobody reads the shorter row as a change in behaviour.
