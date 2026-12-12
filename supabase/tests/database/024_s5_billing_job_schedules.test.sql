-- S5-F2 billing job schedules (migration 20261212110000_billing_job_schedules.sql): pg_cron rows for the two billing
-- routes, called through the S7 job_invoke. Synthetic addresses and secrets only; everything here is rolled back, so no
-- request leaves the database, and nothing here can charge, refund or send anything.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(18);

-- ------------------------------------------------------------ the billing job rows
-- The heartbeat rule (src/modules/billing/reconcile.ts) calls a job stale after twice its interval: 15 and 60 minutes.
select results_eq(
  $$select jobname::text, schedule::text, command::text, active from cron.job where jobname like 'oiee-billing%' order by jobname collate "C"$$,
  $$values
    ('oiee-billing', '*/15 * * * *', 'select public.job_invoke(''/api/jobs/billing'', 300000)', true),
    ('oiee-billing-reconcile', '37 * * * *', 'select public.job_invoke(''/api/jobs/billing-reconcile'', 300000)', true)$$,
  'the billing job runs every 15 minutes and the billing reconcile at :37 each hour, each through job_invoke');
select ok((select count(*) = 2 and bool_and(has_function_privilege(username::name, 'public.job_invoke(text, integer)', 'execute'))
     from cron.job where jobname like 'oiee-billing%'),
  'exactly one row per billing route, and the role each runs as may run job_invoke');

-- ------------------------------------------------------------ job_invoke: the two billing paths join the allowlist
select lives_ok($$select public.job_invoke('/api/jobs/billing')$$, 'the billing path is allowed');
select lives_ok($$select public.job_invoke('/api/jobs/billing-reconcile')$$, 'the billing reconcile path is allowed');
select throws_ok($$select public.job_invoke('/api/jobs/billing/')$$, '22023', 'job_invoke: unknown job path',
  'a path with a trailing slash is still refused');
select lives_ok($$select public.job_invoke('/api/jobs/notifications')$$, 'the notifications path is allowed (Q01)');
select lives_ok($$select public.job_invoke('/api/jobs/texts')$$, 'the caller texts path is allowed (Q01)');
select throws_ok($$select public.job_invoke('/api/jobs/routing')$$, '22023', 'job_invoke: unknown job path',
  'a route that is not scheduled (routing) stays outside the allowlist');
select throws_ok($$select public.job_invoke('/api/billing/checkout')$$, '22023', 'job_invoke: unknown job path',
  'the customer checkout route can never be called from cron');
select throws_ok($$select public.job_invoke('/api/jobs/unknown')$$, '22023', 'job_invoke: unknown job path',
  'an unlisted path is still refused');
select ok(not has_function_privilege('anon', 'public.job_invoke(text, integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.job_invoke(text, integer)', 'execute')
      and not has_function_privilege('service_role', 'public.job_invoke(text, integer)', 'execute'),
  'the API roles still cannot run job_invoke');
select ok((select prosecdef and 'search_path=""' = any(proconfig) from pg_proc where oid = 'public.job_invoke(text, integer)'::regprocedure),
  'job_invoke is still security definer with an empty search_path');

-- ------------------------------------------------------------ not wired: nothing happens
create temp table queue_before as select coalesce(max(id), 0) as max_id from net.http_request_queue;
create temp table writes_before as
  select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint as n
    from pg_stat_xact_user_tables where schemaname !~ '^pg_temp' and schemaname <> 'cron';
do $$
declare r record;
begin
  for r in select command from cron.job where jobname like 'oiee-billing%' order by jobname collate "C" loop
    execute r.command;
  end loop;
end
$$;
select is((select count(*)::integer from net.http_request_queue where id > (select max_id from queue_before)), 0,
  'with no job secrets stored, the billing cron commands queue no request');
select is(
  (select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint
     from pg_stat_xact_user_tables where schemaname !~ '^pg_temp' and schemaname <> 'cron')
    - (select n from writes_before),
  0::bigint,
  'unwired, the billing cron commands write no row outside cron (no usage, alert, refund or invoice row)');

-- ------------------------------------------------------------ wired (synthetic): one POST per run, to our own route
select ok(vault.create_secret('https://jobs.synthetic.test', 'oiee_job_base_url') is not null
      and vault.create_secret('synthetic-runner-secret-2', 'oiee_job_runner_secret') is not null,
  'both job secrets stored (synthetic)');
create temp table req_b as select public.job_invoke('/api/jobs/billing', 300000) as id;
create temp table req_r as select public.job_invoke('/api/jobs/billing-reconcile', 300000) as id;
select results_eq(
  $$select q.method::text, q.url::text, q.headers->>'Authorization', q.timeout_milliseconds
      from net.http_request_queue q where q.id in (select id from req_b union all select id from req_r)
     order by q.url::text$$,
  $$values
    ('POST', 'https://jobs.synthetic.test/api/jobs/billing', 'Bearer synthetic-runner-secret-2', 300000),
    ('POST', 'https://jobs.synthetic.test/api/jobs/billing-reconcile', 'Bearer synthetic-runner-secret-2', 300000)$$,
  'wired, each billing run posts once to its own route with the bearer');

-- ------------------------------------------------------------ money stays off
select ok(not exists(select 1 from public.billing_plans where overage_mode <> 'off' or refund_mode = 'auto'),
  'no plan charges overage or auto-approves a refund: scheduling the jobs turns no money switch on');
select ok(not exists(select 1 from cron.job where jobname like 'oiee-billing%' and (command like '%synthetic-runner-secret%' or command ilike '%bearer%')),
  'no billing cron command carries a secret');

select * from finish();
rollback;
