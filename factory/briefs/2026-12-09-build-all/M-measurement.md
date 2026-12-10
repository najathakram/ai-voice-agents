# Measurement fixes (from the measurement pass; see docs/26-measurement.md in the worktree)

Read `RULES.md` and `docs/26-measurement.md` first. Principles that bind every item: first-party data only; ids and
enums only, never caller words, notes or search text; no metric about a person; the AI's own claim is never counted
as an outcome; every count links to the records behind it.

Placement:
- **M1, M2, M4**: built by the M builder after the S2 backend fix lands (this file, section "M builder").
- **M3**: split. The database half is ruling H13 in `S2-fix-brief-1.md`; the triage half is in the M builder.
- **S3 to S7 items**: copied into those briefs (S3 and S4 already amended; S5 to S7 briefs must include the section
  "Measurement" below when written).

## M builder

### M1 "Something was wrong with this call" (docs/06 call feedback; the product's counter-metric)
- Migration `supabase/migrations/20261209000550_measurement.sql`: table `call_feedback` (`tenant_id`, `id`,
  `call_id` composite FK, `user_id` membership FK, `reason` check in `wrong_information`, `promised_something`,
  `wrong_price`, `booking_problem`, `should_have_transferred`, `hard_to_understand`, `other`; `created_at`;
  `withdrawn_at`). One live row per call and person (partial unique). SELECT for members of the tenant.
- RPCs (member, audited with ids and the reason enum only): `call_feedback_set(p_tenant_id, p_call_id, p_reason)`
  (insert or change the reason), `call_feedback_withdraw(p_tenant_id, p_call_id)` (Undo).
- Setting feedback also sets the call's follow-up to `needs_action` when it was `none` (it now needs a person), in
  the same transaction, with its own audit row. Withdrawing does not undo that (the person can mark it done).
- UI on call detail (both the Calls detail page and the Today detail pane): a quiet button "Something was wrong"
  that opens a short list of the reasons in plain words ("It gave wrong information", "It promised something we do
  not do", "It gave a wrong price", "The booking went wrong", "It should have put the caller through to us",
  "It was hard to understand", "Something else"), one tap to choose; afterwards the call shows "You said: <reason>"
  with "Change" and "Remove" (Undo toast). Copy rules as RULES.md. No free text field (the transcript already holds
  the details; a note belongs on the customer).
- Today: a call with feedback shows the reason as its need line.

### M2 Usage signals (mistake recovery, aggregate only)
- Table `usage_signals` (`tenant_id`, `id`, `user_id`, `signal` check in `undo_used`, `undo_refused`, `save_failed`;
  `area` check in `today`, `calls`, `customers`, `appointments`, `receptionist`, `settings`, `notifications`;
  `action` text matching `^[a-z_.]{1,60}$`; `created_at`). No resource id, no text.
- RPC `record_signal(p_tenant_id, p_signal, p_area, p_action)`: member only, refuses unknown values, at most 200 rows
  per user per hour (silently dropped above that). Members cannot SELECT the table (no grant, no policy); only the
  service role reads it, for the platform pilot review (S6).
- Client helper `recordSignal()` in `src/lib/signals.ts`: fire and forget, never blocks or alters the UI, swallows
  errors. Called from the existing Undo and failed-save paths in Today, Calls and Customers (the shared toast code
  is the right single place if it can see the outcome; otherwise each screen's handler).
- Purge rows older than 180 days in the existing jobs route pattern (`src/app/api/jobs/maintenance/route.ts`, guarded
  like `process-inbox`).

### M3 (triage half) Handled means verified
- The scheduling migration (H13) adds disposition `booking_pending` and keeps `booked` for calls whose linked visit
  is confirmed or done. Update `src/modules/calls/{types,triage}.ts`: `booking_pending` needs you with reason
  "Asked to book, not confirmed yet"; `NEEDS_OWNER_FILTER` and `HANDLED_FILTER` updated in step; extend
  `tests/integration/today-queue.test.ts` combinations to include the new value (the rule and the filters must still
  agree over every combination). Badge text in `status-badges.tsx`.
- `answered7d` excludes spam. Headline wording unchanged.

### M4 Calls outcome filter (docs/06 "filter by outcome")
- `/calls` gets an outcome filter (chips, in the URL as `outcome=`): All, Needs you, Booked, Waiting on a booking,
  Lead, Call back, Transferred, Questions only, Hung up, Spam, Not sorted yet. Each label is the plain word for one
  disposition; "Transferred" has the help text "We passed the call to you. We cannot see whether it was answered."
- The empty state for a filter says which filter is on and offers "Show all calls".

### Tests for the M builder
pgTAP for both tables (grants, tenant isolation, one live feedback row, rate limit, members cannot read signals,
audit rows). Integration: feedback flips a `none` call to `needs_action` and Today shows it; triage combinations.
E2E: give feedback, change it, remove it with Undo, keyboard path, axe; outcome filter chips and the empty state;
a failed save records a `save_failed` signal (read with the service client in the test). Screenshots at six widths
for the call detail with feedback and the calls filter into `factory/evidence/screenshots/M-measurement/`.
Gates as RULES.md, full E2E and pgTAP last.

### Reuse items for the M builder (from reuse-audit.md, lead ruling)
- Replace `normalizePhone` in `src/lib/format.ts` with `libphonenumber-js` (exact `1.13.18`, MIT), using its
  `min` metadata, default country US, still refusing extensions; keep the function name and signature so callers do
  not change. Before switching, test that the synthetic 555-01xx numbers used across the seeds still normalise
  exactly as today (the library may call them invalid); if they do not, keep accepting them through an explicit,
  tested allowance for the 555-0100 to 555-0199 fictional range and say so in the report.
- Vendor the all-tables RLS check from `supabase-test-helpers` (MIT, 0.0.6) into `supabase/tests/database/`
  with its LICENSE text: one pgTAP assertion that every table in `public` has row level security on. Record it.

## Measurement section for briefs S5, S6, S7 (paste when writing them)
- **S5 billing**: usage meter shows minutes from our own call records next to the plan allowance, with the
  definition; alerts at 80% and 100% to the owner; never suspend service silently when minutes run out (docs/18
  Gate D); cancellation only through the Stripe hosted portal, no extra steps; platform metrics (active, past due,
  recovered in grace) for admins only; `incomplete` and trial never counted as paying.
- **S6 team, settings, admin**: owner "Last 7 days" strip at the top of `/calls` (answered, needed you, done, jobs
  from calls, confirmed visits; each links to the filtered list; counts not percentages under 20). Platform admin
  "Pilot review" page per business and week computing every metric in docs/26 with definition, n, and links; reads
  `usage_signals` and `call_feedback` in aggregate only; no per-person figures anywhere.
- **S7 operations**: ingest lag (received to processed) P50 and P95, failed inbox rows, calls without a full
  snapshot after 1 hour, reconciliation backlog and age, tool call duration P95 (from `tool_calls.duration_ms`), all
  on the status page with thresholds that turn the business-facing status to "Delayed" honestly.

## Reuse section for briefs S5, S6, S8 (from reuse-audit.md, lead ruling; paste when writing them)
- **S5**: official `stripe` SDK (exact `23.3.0`), hosted Checkout and Portal; our usage ledger is the source of
  truth; reject `stripe/sync-engine` (no tenant model, its README warns on access control) and the archived
  `nextjs-subscription-payments`.
- **S6**: Supabase Auth TOTP MFA with an `aal2` policy for platform admins (no package); `papaparse` (exact `5.7.1`,
  MIT) with `escapeFormulae` for CSV export; the shared data table from S3. Invitations are ours (Basejump's tokens
  are plaintext and never expire; read for flow only).
- **S8**: Next.js built-in `manifest` file convention plus a small hand-written, static-only service worker;
  `@serwist/next` rejected (webpack plugin, more than we need).
- Never: `pg-boss` (open SQL injection advisories), `googleapis` (240 MB), Cal.com and Easy!Appointments code
  (AGPL/GPL, reference only), `schedule-x` (pins an old temporal-polyfill), `web-push` (MPL-2.0, owner decision).
