# Review B5 (strip and CSV), feat/s6 working tree over main 4d04470

**Verdict: FAIL** (1 major). Everything else holds; one small fix turns this to PASS.

Commands run: `corepack pnpm lint` exit 0; `corepack pnpm typecheck` exit 0;
`corepack pnpm vitest run --project unit tests/unit/{csv-export,last7,measurement}.test.ts` exit 0 (3 files, 23 tests).
Integration, pgTAP and e2e were read, not run (CI judges).

## What holds
- Tenancy: the route calls `requireRole(["owner","manager"])` on the server (401/403), reads through the member's own
  client (RLS plus `.eq("tenant_id")`), never the service client. `calls_export_record` is SECURITY DEFINER,
  `search_path = ''`, revoked from public and anon, granted to authenticated, checks `auth.uid()`, `private.has_role`
  (which also refuses suspended tenants), validates outcome and count, and writes `private.write_audit` with
  `{outcome, count}` only. The route builds the CSV only after the RPC answers ok. The strip and Export render only for
  owner and manager; the strip counts go through RLS with the tenant filter, so no cross-tenant count is possible.
- Strip = list: answered, need you and done use the same `onlyAnswered` / `NEEDS_OWNER_FILTER` / `HANDLED_FILTER` and
  the same `sinceCutoff(now)` on `sort_at` as `fetchCallsPage`. Jobs and visits are plain tiles. Today's answered line
  now calls `onlyAnswered`, same predicate as before (completed, not spam), meaning unchanged.
- CSV: papaparse 5.7.1 exact (package.json, lock, register, notices), `escapeFormulae: true`, phones formatted on the
  server, times in the tenant zone with the zone in the header, no summary/transcript/recording column, `no-store`,
  `nosniff`, filename `calls-YYYY-MM-DD.csv` in the tenant day.
- Failing tests: all four named lines exist under their names and are red at 4d04470 (`queryLast7`,
  `queryCallsForExport`, `@/lib/csv`, the route and the RPC do not exist there). pgTAP 011 has plan(30) and 30 tests.
- Deviations accepted: `since=7d` with no outcome = answered calls (the decision's own link `/calls?since=7d` needs
  it; the page says so and offers "Show all time"); 500-row pages (under PostgREST's 1000 cap) with a 5,000 cap;
  non-US phones as "(+44) 20 7946 0958".

## Findings

1. **Major.** `src/app/(app)/calls/page.tsx:64` passes `timeZoneLabel(tz)` ("Eastern Time") to the dialog, rendered
   at `src/components/calls/export-dialog.tsx:31` as "Times are in Eastern Time." `tests/e2e/calls-strip.spec.ts:154`
   expects "Eastern time" (Playwright `toContainText` is case sensitive), so the e2e goes red in CI on both projects.
   The copy also breaks sentence case and disagrees with the strip's "Eastern time." Fix: put the
   `.replace(/ Time$/, " time")` from `windowLine` (outcome-filter.ts:67) into one exported helper (for example
   `zoneWords(tz)` in outcome-filter.ts), use it in `windowLine` and for `zone` in page.tsx; add a unit assertion.

2. Minor. `src/app/(app)/calls/page.tsx:114` builds chip hrefs with `outcomeHref(f.value, q)`, dropping `since`; and on
   `/calls?since=7d` the "All calls" chip carries `aria-current="page"` while the list shows answered calls only. Fix:
   pass `since` to the chip hrefs (or accept leaving the window, but then say so), and give no chip `aria-current` when
   `since && outcome === "all"`, or label it from `viewLabel`.

3. Minor. Export failures have no in-app state: the button is a plain `<a download>`, so a 403/500 JSON answer shows
   only as a failed browser download (RULES.md: error states). Same for truncation: `X-Export-Truncated` is invisible
   to the person, and the comment at `src/modules/calls/queries.ts:322` ("The file says so") is untrue. Fix: either
   fetch the file in the dialog and show a plain error line in a `role="status"`, or at least correct the comment and
   leave the dialog's "up to 5,000 calls" as the only promise.

4. Minor. `supabase/migrations/20261212040500_calls_export.sql:42` records `outcome` and `count` but not the window, so
   the audit cannot tell a 7-day export from an all-time one. Fix (needs a signature change, so only if the lead
   wants it now): add `p_since text` checked against `('7d')` or null and store it in metadata.

5. Minor. `src/lib/csv.ts:20` fallback `(${e164})` gives "(+999)" for an unparseable number; spreadsheets may read
   a bare parenthesised number as negative. Fix: fall back to the formatted digits with a word, for example
   `+999` -> `Intl 999`, or let the plus through and accept papaparse's leading quote for that rare case.

6. Minor (observation for the lead). "done" uses `HANDLED_FILTER`, which counts spam as done, while "answered"
   excludes spam; with need-you also counting failed calls, the tiles do not add up (e2e seed: 6 answered, 3 need you,
   4 done). This is what the decision asks; the lead may want one line of help text or a ruling.

7. Minor. `.claude/code-map/_meta.json` note names B1 and B2 but not B5 (the CHANGELOG and measurement.md rows are
   present). Fix: add "S6 B5 strip and calls CSV (measurement.md)" to the note.

Not B5's: e2e and integration afterAll comments correctly note tenants with audit rows cannot be deleted
(append-only trigger); leftover synthetic rows only.
