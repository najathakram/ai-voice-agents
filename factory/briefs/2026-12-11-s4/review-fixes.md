PASS

# S4 re-check of two fixes before PR 8 (worktree feat/s4, uncommitted diff) 2026-12-11

Blockers 0. Majors 0. Minors 1. Product source and tests were not edited (no test typos found).

## Fix 1: urgent alert text on 429 falls back at once
- `public.notification_delivery_finish_service`, supabase/migrations/20261212020100_notifications.sql:991-1002. On
  `retryable`, an `sms` + `alert` delivery whose event is `urgent and kind = 'urgent_call'` gets no delay and goes to
  `failed` with the code kept; everything else still uses `private.delivery_retry_delay`.
- Urgent test matches the fallback exactly: `private.deliveries_fallback_trigger` (same file :683-716) fires for
  `channel = 'sms' and kind = 'alert'` (trigger WHEN) and inserts only when `e.urgent and e.kind = 'urgent_call'`. Same
  join, same predicate. The fallback treats no more kinds as urgent than the fix does. `failed` is in the trigger's
  status set and the old status is `sending`, so the trigger fires.
- No suppression, no breaker: the retryable branch never calls `private.text_error_effects` (only `rejected` does,
  :1012-1016); the worker (src/modules/texts/send.ts:91-92) just reports `retryable`.
- Scratch probes (scratch copy of 007, not in the repo), all green: the urgent fallback email on `retryable` still
  waits; a non-urgent `alert` sms on 20429 waits and queues no email; the urgent 429 left no active suppression on the
  owner phone.

## Fix 2: first caller text carries the rates and STOP/HELP line
- `caller_text_context_service`, supabase/migrations/20261212020200_texts.sql:973-980: `first_text` is false only if
  another row with the same `tenant_id` and `to_e164`, and status `sent` or `delivered`, exists. `waiting`, `held`,
  `sending`, `unknown`, `undelivered`, `failed` and `skipped` (including superseded) do not count.
- Tenant filter: `x.tenant_id = ct.tenant_id` is present. Scratch probe: tenant B sent to the number, tenant A's text
  stays `first_text = true`. Mutation (filter removed) turns that probe red, so it is load-bearing. Superseded,
  held, waiting and failed rows all leave `first_text = true` (probed).
- src/modules/texts/templates.ts:100-118: moved and cancelled use `fullLine` when `firstText`, else the short line;
  confirmation always uses `fullLine`. STOP appears once in every variant (en and es), checked by
  tests/unit/texts-templates.test.ts. send.ts parses `first_text` as required (`z.boolean()`); owner jobs set
  `firstText: false`. types.ts documents the field.
- Shipped copy: no en or em dash in templates.ts or in any added line of the src/migration diff.

## Minor
- m-1. 008_texts.test.sql:416-438 has no cross-business case for `first_text`; the tenant filter is right today but
  only my scratch probe guards it. Fix: add one case (other business has a `sent` text to the same number, this
  business's text is still `first_text = true`), plan 198 to 199. Not blocking.

## pgTAP (run, not read)
Throwaway container `public.ecr.aws/supabase/postgres:17.12.0.006` (removed afterwards). Shims for the bare image only:
stub `storage.buckets` / `storage.objects` / `storage.foldername`, and `auth.uid()` / `auth.role()` / `auth.jwt()`
reading `request.jwt.claims`. All 8 migrations applied in order with `ON_ERROR_STOP=1`, each exit 0.

| File | Result |
|---|---|
| 000_rls_all_tables | 1/1 |
| 001_tenancy_rls | 31/31 |
| 002_calls_inbox | 24/24 |
| 003_security_hardening | 37/37 |
| 004_customers | 138/138 |
| 004b_customer_list | 20/20 |
| 004c_stale_save | 35/35 |
| 005_scheduling | 426/426 |
| 006_measurement | 75/75 |
| 007_notifications | 200/200 |
| 008_texts | 198/198 |
| **Total** | **1185/1185, 0 not ok** |

## Gates (run one at a time in the worktree)
- `corepack pnpm lint`: exit 0.
- `corepack pnpm typecheck`: exit 0.
- `corepack pnpm vitest run tests/unit/texts-templates.test.ts tests/unit/texts-send.test.ts`: exit 0, 2 files, 35/35.
