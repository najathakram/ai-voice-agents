# Code map changelog (newest first; at most 30 entries, 40 KB)

- **2026-12-12** S6 B8 Google connect + P26-F2 + P33: start and callback routes, oauth_states, finishConnect, Google rows on /settings/scheduling, five-scope check, calendars.get id (provider-contracts section 19), migration 20261212090000, pgTAP 013; revalidatePath(/appointments) with a guard test. Fix round 1: Disconnect skips the Google revoke when another person is on the same account (google-account.ts), Check now owner only, `wrong_address` and the start gate, 404 HTML page, `__Secure-` cookie, seam guard, pgTAP 013 via calendar_reconcile_due_service.
- **2026-12-11** S7 schedules: 20261212060000_job_schedules.sql (`job_invoke`, Vault-wired pg_cron plus pg_net, `oiee-*` jobs incl. scheduling); ops.md Schedules line; provider-contracts section 18 (S6 holds 17).
- **2026-12-11** P32: scheduling-ledger T2 flaked on the 0-4 minute first-listing jitter of a new calendar (not an engine bug); `w.listIn` in scheduling-world.ts, T2 pinned, T2b worst case; scheduling.md note; L-058.
- **2026-12-11** P2 calendar screen: new area appointments-ui.md (route /appointments with freeTimes action; components/appointments range, present, words, model and the screen parts); nav gains Appointments; FullCalendar v7 is one package, @fullcalendar/react with sub-path plugins. L-057.
- **2026-12-11** S3: new area file receptionist.md (knowledge, fixed lines, prices, voice tools, compile, releases, transfer); INDEX rows for receptionist, tools API, server tool-auth/handler, migrations 20261212010000/010100.
- **2026-12-11** S4 merge with P26: provider-contracts Twilio section renumbered 16 (sms.ts cites it); 007/008 fixtures give pending_external visits a calendar and model moves by sync_version; bell GET route, L-049.
- **2026-12-11** S4 notifications and texts: new area file texts.md; INDEX rows for modules, routes and migrations 020100/020200.
- **2026-12-11** P26 fix round 2: trigger bumps the generation on every null->connection change of a non-held visit (M1-R); planner deletes older generations of a visit with no calendar; property INV-7b (no stray event on a calendar the visit is not assigned to).
- **2026-12-11** P26 fix round 1: sync.ts visitsFor fails closed (B1), trigger regen on null->connection (M1), per-visit next_sync_at and visit_only note (M2); tests/unit/scheduling-reconcile-errors.test.ts; L-048. tests/support/confirm-proof.ts: INV-2 proof snapshots the calendar when the record is answered (CI seeds 1003 and 1006 were a check race, not an engine fault).
- **2026-12-11** P26 migration ruling: 0500 restored byte for byte; new 20261209000550_scheduling_v2.sql drops the 0500 scheduling objects and creates the branch version. scheduling.md rows.
- **2026-12-11** P26: scheduling.md rewritten for the O2 reconciler (sync.ts planner and engine, record RPC, migration 0700); event ledger removed. provider-contracts section 15 added.
- **2026-12-11** S5 billing: new area billing.md (Stripe adapter, billing module, migration 20261212050000); INDEX rows Billing, API, DB, Routes; calls/process.ts dispatch map.
- **2026-12-11** flakes: tests/e2e/fixtures.ts (worker-scoped `mine` data); shell-bugs1.spec.ts moved onto it. Row in core.md. scripts/validate-lessons.mjs --digest reads this project's "## L-NNN category:" and "- Lesson:" shapes (it wrote an empty digest).
- **2026-12-11** S8 installable app: app/manifest.ts (oiee), public/sw.js (static-only cache, /offline fallback), components/pwa (install store, install item, offline bar in (app) layout), /sw.js and /offline public, scripts/render-icons.mjs. Area file pwa.md.
- **2026-12-11** S6 B3: pause (receptionist_pauses, receptionist_routing, 7 public + 2 service RPCs, migration 20261212040300), src/modules/pause, voice-routing seam, /api/jobs/routing, /settings/pause, Today banner. New area file pause.md.
- **2026-12-11** S6 B6: /settings/scheduling (people, visit types, opening hours, closed days) on the existing settings RPCs, Scheduling line in sections.ts, revalidate path fix in scheduling/actions.ts. Rows in settings.md.
- **2026-12-11** S6 B2: team (invitations table, 10 RPCs, migration 20261212040200), src/modules/team, /settings/team, /join, expired-link offer, APP_BASE_URL. New area file team.md.
- **2026-12-11** S6 B2 fix round 1: 90 s send floor, public link cap, no provider-error branching, audited expired close, self step-down dialogs (no Undo).
- **2026-12-11** S6 B5: Calls Last 7 days strip (loadLast7, outcome "done", since=7d), calls CSV (src/lib/csv.ts, /api/exports/calls, calls_export_record, migration 20261212040500), papaparse 5.7.1. Rows in measurement.md.
- **2026-12-11** S6 B1: /settings area (sections.ts registry, Business), tenant_settings_save + voicemail_number (migration 20261212040100), tenant switcher and active_tenant cookie setter, nav by role and phone More sheet. New area file settings.md.
- **2026-12-11** S7: new area ops.md (queue lanes and fence token, Phonic client and reconcile, recording copy and sweep, ops status and Delayed note); INDEX rows for API, calls, Phonic, UI, DB.
- **2026-12-10** Cleanup (P27, P28): removed unused phonic and next-themes; added money, redact-addresses, html-escape, strict-fake, CI job guards (audit gate, migration immutability, test tamper report). Rows in core.md.
- **2026-12-10** P24: scripts/lib/unmeasured-merges.mjs (+ .d.mts); docs-sync metrics check skips a merge that adds its own metrics row (numstat, one git log); a load or run failure of the merge check is reported as a problem (exit 2).
- **2026-12-10** scripts/test-process-gate.sh (pnpm test:gate): 28 cases for hooks and process scripts in a throwaway clone.
- **2026-12-10** Process gate hardening: repoRoot() in scripts/lib/tasks.mjs, unpushed-work lines in resume scan, shell-independent hook commands, status rule limited to product code.
- **2026-12-10** Process gate: resume scan, task ledger check, metrics recorder, git hooks, briefs moved to factory/briefs. Row in core.md.
- **2026-12-09** Customers bug batch 1 merged (versions, merged numbers, search, consent); Today failure toasts sticky. Rows in core.md.
- **2026-12-09** Audit bug batch 1 (Today, shell): calls group/search/recording modules, refresh component, session and redirect helpers, root pages; docs gate (validators, Stop hook). Rows in core.md.
- **2026-12-09** Refreshed to 38f6202: new area files scheduling.md, measurement.md, google.md; INDEX row detail moved to core.md. Added scripts/validate-code-map.mjs to `pnpm check:docs` and a Stop hook that blocks when source changed after the mapped sha.
- **2026-12-10** Recording player applies a renewed link that comes back identical (no signature change). Map stamped to f866467.

Older entries: `git log -- .claude/code-map`
