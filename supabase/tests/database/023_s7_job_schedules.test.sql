-- S7 job schedules (migration 20261212060000_job_schedules.sql): pg_cron rows for our job routes and job_invoke (pg_net POST with Bearer from Vault).
-- Synthetic addresses and secrets only; everything here is rolled back, so no request leaves the database.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(33);

-- ------------------------------------------------------------ extensions and function shape
select ok(exists(select 1 from pg_extension where extname = 'pg_cron'), 'pg_cron is installed');
select ok(exists(select 1 from pg_extension where extname = 'pg_net'), 'pg_net is installed');
select has_function('public', 'job_invoke', array['text', 'integer'], 'job_invoke(text, integer) exists');
select ok((select prosecdef from pg_proc where oid = 'public.job_invoke(text, integer)'::regprocedure),
  'job_invoke is security definer');
select ok((select 'search_path=""' = any(proconfig) from pg_proc where oid = 'public.job_invoke(text, integer)'::regprocedure),
  'job_invoke pins an empty search_path');
select ok(not has_function_privilege('anon', 'public.job_invoke(text, integer)', 'execute'), 'anon cannot run job_invoke');
select ok(not has_function_privilege('authenticated', 'public.job_invoke(text, integer)', 'execute'),
  'authenticated cannot run job_invoke');
select ok(not has_function_privilege('service_role', 'public.job_invoke(text, integer)', 'execute'),
  'service_role cannot run job_invoke');

-- ------------------------------------------------------------ the job rows
select results_eq(
  $$select jobname::text, schedule::text from cron.job where jobname like 'oiee-%' order by jobname collate "C"$$,
  $$values
    ('oiee-billing', '*/15 * * * *'),
    ('oiee-billing-reconcile', '37 * * * *'),
    ('oiee-cron-history-purge', '41 3 * * *'),
    ('oiee-maintenance', '17 * * * *'),
    ('oiee-notifications', '* * * * *'),
    ('oiee-ops', '* * * * *'),
    ('oiee-process-inbox', '* * * * *'),
    ('oiee-reconcile', '*/5 * * * *'),
    ('oiee-recordings', '* * * * *'),
    ('oiee-scheduling', '* * * * *'),
    ('oiee-texts', '* * * * *')$$,
  'eleven oiee jobs on their schedules (S7 six and the purge, S5-F2 two billing, Q01 notifications and texts)');
select ok((select bool_and(active) from cron.job where jobname like 'oiee-%'), 'every oiee job is active');
select results_eq(
  $$select jobname::text, command::text from cron.job
     where jobname like 'oiee-%' and jobname <> 'oiee-cron-history-purge' order by jobname collate "C"$$,
  $$values
    ('oiee-billing', 'select public.job_invoke(''/api/jobs/billing'', 300000)'),
    ('oiee-billing-reconcile', 'select public.job_invoke(''/api/jobs/billing-reconcile'', 300000)'),
    ('oiee-maintenance', 'select public.job_invoke(''/api/jobs/maintenance'', 300000)'),
    ('oiee-notifications', 'select public.job_invoke(''/api/jobs/notifications'', 300000)'),
    ('oiee-ops', 'select public.job_invoke(''/api/jobs/ops'', 300000)'),
    ('oiee-process-inbox', 'select public.job_invoke(''/api/jobs/process-inbox'', 300000)'),
    ('oiee-reconcile', 'select public.job_invoke(''/api/jobs/reconcile'', 90000)'),
    ('oiee-recordings', 'select public.job_invoke(''/api/jobs/recordings'', 330000)'),
    ('oiee-scheduling', 'select public.job_invoke(''/api/jobs/scheduling'', 300000)'),
    ('oiee-texts', 'select public.job_invoke(''/api/jobs/texts'', 300000)')$$,
  'each route job calls job_invoke with its own path and timeout');
select is((select command::text from cron.job where jobname = 'oiee-cron-history-purge'),
  'delete from cron.job_run_details where coalesce(end_time, start_time) < now() - interval ''7 days''',
  'run history older than 7 days is purged');
select ok((select bool_and(has_function_privilege(username::name, 'public.job_invoke(text, integer)', 'execute'))
     from cron.job where jobname like 'oiee-%'),
  'the role each job runs as may run job_invoke');

-- ------------------------------------------------------------ path allowlist
select throws_ok($$select public.job_invoke('/api/jobs/unknown')$$, '22023', 'job_invoke: unknown job path',
  'an unlisted path is refused');
select throws_ok($$select public.job_invoke('https://elsewhere.synthetic.test/x')$$, '22023',
  'job_invoke: unknown job path', 'a full address is refused');
select throws_ok($$select public.job_invoke(null)$$, '22023', 'job_invoke: unknown job path', 'a null path is refused');

-- ------------------------------------------------------------ not wired: nothing happens
create temp table queue_before as select coalesce(max(id), 0) as max_id from net.http_request_queue;
select is(public.job_invoke('/api/jobs/ops'), null::bigint, 'with no job secrets stored, job_invoke does nothing');
select is((select count(*)::integer from net.http_request_queue where id > (select max_id from queue_before)), 0,
  'no request is queued when the environment is not wired');

-- Every scheduled command, run as cron runs it with nothing wired, writes nothing outside cron's own history:
-- no scheduling, call or queue row, and no request (the CI and local databases run these every minute).
create temp table writes_before as
  select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint as n
    from pg_stat_xact_user_tables where schemaname !~ '^pg_temp' and schemaname <> 'cron';
do $$
declare r record;
begin
  for r in select command from cron.job where jobname like 'oiee-%' order by jobname collate "C" loop
    execute r.command;
  end loop;
end
$$;
select is(
  (select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint
     from pg_stat_xact_user_tables where schemaname !~ '^pg_temp' and schemaname <> 'cron')
    - (select n from writes_before),
  0::bigint,
  'unwired, every oiee cron command writes no row outside cron (no test data touched, no request queued)');

-- ------------------------------------------------------------ half wired: the run fails loudly
select ok(vault.create_secret('https://jobs.synthetic.test', 'oiee_job_base_url') is not null,
  'base address stored (synthetic)');
select throws_ok($$select public.job_invoke('/api/jobs/ops')$$, '22023',
  'job_invoke: only one of the two job secrets is stored', 'only the address stored: the run raises');

-- ------------------------------------------------------------ wired: one POST with the bearer
select ok(vault.create_secret('synthetic-runner-secret-1', 'oiee_job_runner_secret') is not null,
  'runner secret stored (synthetic)');
create temp table req as select public.job_invoke('/api/jobs/ops') as id;
select isnt((select id from req), null::bigint, 'wired: job_invoke returns a request id');
select results_eq(
  $$select q.method::text, q.url::text, q.headers->>'Authorization', q.timeout_milliseconds
      from net.http_request_queue q join req on req.id = q.id$$,
  $$values ('POST', 'https://jobs.synthetic.test/api/jobs/ops', 'Bearer synthetic-runner-secret-1', 300000)$$,
  'the queued request posts to the route with the bearer and the timeout');

-- A secret pasted with a trailing newline is trimmed.
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'oiee_job_runner_secret'), e'synthetic-runner-secret-1\r\n'); end $$;
create temp table r_trim as select public.job_invoke('/api/jobs/ops') as id;
select is((select q.headers->>'Authorization' from net.http_request_queue q join r_trim r on r.id = q.id),
  'Bearer synthetic-runner-secret-1', 'a trailing newline on the stored secret is trimmed');

-- A trailing slash on the stored address is dropped.
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'oiee_job_base_url'), 'https://jobs.synthetic.test/'); end $$;
create temp table r_sched as select public.job_invoke('/api/jobs/scheduling') as id;
select is((select q.url::text from net.http_request_queue q join r_sched r on r.id = q.id),
  'https://jobs.synthetic.test/api/jobs/scheduling', 'a trailing slash on the address is dropped');

-- Timeouts are clamped to 1 s .. 330 s.
create temp table r_long as select public.job_invoke('/api/jobs/recordings', 999999) as id;
select is((select q.timeout_milliseconds from net.http_request_queue q join r_long r on r.id = q.id),
  330000, 'a long timeout is clamped to 330 s');
create temp table r_short as select public.job_invoke('/api/jobs/recordings', 10) as id;
select is((select q.timeout_milliseconds from net.http_request_queue q join r_short r on r.id = q.id),
  1000, 'a short timeout is raised to 1 s');

-- A local http host is allowed for development.
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'oiee_job_base_url'), 'http://host.docker.internal:3000'); end $$;
create temp table r_local as select public.job_invoke('/api/jobs/process-inbox') as id;
select is((select q.url::text from net.http_request_queue q join r_local r on r.id = q.id),
  'http://host.docker.internal:3000/api/jobs/process-inbox', 'a local http host is allowed');

-- Plain http to anywhere else, or an address with a path, is refused.
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'oiee_job_base_url'), 'http://jobs.synthetic.test'); end $$;
select throws_ok($$select public.job_invoke('/api/jobs/ops')$$, '22023',
  'job_invoke: the job base address must be https with no path', 'plain http to a remote host is refused');
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'oiee_job_base_url'), 'https://jobs.synthetic.test/x'); end $$;
select throws_ok($$select public.job_invoke('/api/jobs/ops')$$, '22023',
  'job_invoke: the job base address must be https with no path', 'an address with a path is refused');
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'oiee_job_base_url'), 'https://user@jobs.synthetic.test'); end $$;
select throws_ok($$select public.job_invoke('/api/jobs/ops')$$, '22023',
  'job_invoke: the job base address must be https with no path', 'an address with a user part is refused');

-- ------------------------------------------------------------ the secret never appears in the job rows
select ok(not exists(select 1 from cron.job where command like '%synthetic-runner-secret%' or command ilike '%bearer%'),
  'no cron command carries a secret');

select * from finish();
rollback;
