PASS

Review 2 of S7 job schedules, checked against REVIEW-SCHEDULES-1. Read-only; no database was run.

Round-1 findings:
1. Closed. Each `job_invoke` id is now saved to its own temp table in a separate statement (req, r_trim, r_sched, r_long, r_short, r_local) and then joined, so every row the function inserts is visible to the next statement. Plan is 32 and I count 32 assertions. On a fresh reset each one should pass. The CR LF check works: `regexp_replace(.., '^\s+|\s+$', '', 'g')` strips `\r\n` (`\s` covers them, and `$` anchors at the end of the string). The purge expectation at test:48 matches migration:101 byte for byte.
2. Closed. Trimming is at migration:51-52, and the post-wiring 200-only check is in the ADR.
3. Closed. See the DO-block notes below. The unit guard reads the only `"schemas"` key in config.jsonc (line 15), and the unit project includes `tests/unit/**`.
4, 5, 6, 7. Closed: UNVERIFIED in section 16, `--include-all` in the ADR, the comment and `coalesce` fixed, and the decision addendum written.

DO block (migration:108-114):
- It cannot fail the migration for privilege reasons. If `postgres` holds some privilege on the table but no grant option, REVOKE only warns. If it holds no privilege at all, REVOKE raises 42501 (`insufficient_privilege`), which the handler catches. The only uncaught case is 42P01, and both tables exist the moment `create extension pg_net` has run, so that cannot happen on the image.
- It does not break pg_net or cron. The pg_net worker is a background worker running as the bootstrap superuser. `net.http_post` is security definer, so it never uses the caller's table rights. The cron jobs run as `postgres`, which keeps all of its own access. Only anon and authenticated are touched.

Remaining (none blocking):
- NIT, migration:106 and provider-contracts section 16. The revoke is probably a no-op on Supabase. Postgres can only revoke grants it made itself, and the access anon and authenticated have most likely comes through PUBLIC or a grant by `supabase_admin`. Revoking from a named role does not remove a PUBLIC grant, so "the API roles lose read access here" overclaims. Fix: change it to "may lose; the Data API exclusion is the wall that is relied on". The accepted-risk wording in section 16 ("where it can") is already honest.
- NIT, migration:111. To keep the block best effort if pg_net ever renames a table, catch `undefined_table` as well.
- Carried over: the pg_net batch-blocking question must be answered on the local image before staging is wired, as section 16 already says.
