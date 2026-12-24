-- S7 B3 schema tests: ops_status snapshot with hysteresis, member-checked tenant read, platform-admin-only metrics,
-- inbox purge, service-only functions. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(42);

insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-0000000000f1', 'owner-ops-a@synthetic.test', 'authenticated', 'authenticated'),
  ('b0000000-0000-4000-8000-0000000000f2', 'owner-ops-b@synthetic.test', 'authenticated', 'authenticated'),
  ('c0000000-0000-4000-8000-0000000000f3', 'admin-ops@synthetic.test', 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name, status) values
  ('f1111111-1111-4111-8111-111111111111', 'ops-alpha', 'Ops Alpha (synthetic)', 'active'),
  ('f2222222-2222-4222-8222-222222222222', 'ops-bravo', 'Ops Bravo (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role) values
  ('f1111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-0000000000f1', 'owner'),
  ('f2222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-0000000000f2', 'owner');
insert into public.platform_admins (user_id) values ('c0000000-0000-4000-8000-0000000000f3');

-- A clean slate inside this transaction (rolled back at the end).
delete from public.webhook_inbox;
delete from public.ops_status;
delete from public.provider_sync_state;

-- ------------------------------------------------------------ shape
select ok((select relrowsecurity from pg_class where oid = 'public.ops_status'::regclass), 'RLS on ops_status');
select is((select count(*)::integer from pg_policies where schemaname = 'public' and tablename = 'ops_status'), 0,
  'ops_status has no policy: members cannot read the snapshot table');
select has_index('public', 'calls', 'calls_no_full_snapshot_idx', 'index for calls without a full snapshot');

-- ------------------------------------------------------------ a member reads only their own tenant status
insert into public.ops_status (scope, tenant_id, delayed, bad_streak, since)
values ('tenant:f1111111-1111-4111-8111-111111111111', 'f1111111-1111-4111-8111-111111111111', true, 2, '2026-12-01T10:00:00Z');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select is((select delayed from public.ops_tenant_status('f1111111-1111-4111-8111-111111111111')), true, 'own tenant: delayed');
select is((select since from public.ops_tenant_status('f1111111-1111-4111-8111-111111111111')), '2026-12-01T10:00:00Z'::timestamptz, 'own tenant: since');
select is((select count(*)::integer from information_schema.parameters
           where specific_schema = 'public' and parameter_mode = 'OUT'
             and specific_name like 'ops_tenant_status%'), 2, 'the function returns only delayed and since');
select throws_ok($$select * from public.ops_tenant_status('f2222222-2222-4222-8222-222222222222')$$, '42501', null,
  'other tenant id raises');
select throws_ok($$select * from public.ops_tenant_status('99999999-9999-4999-8999-999999999999')$$, '42501', null,
  'unknown tenant id raises the same error');
select throws_ok($$select * from public.ops_tenant_status(null)$$, '42501', null, 'null tenant id raises');
select throws_ok($$select * from public.ops_status$$, '42501', null, 'no direct read of the snapshot table');

-- ------------------------------------------------------------ ops_metrics_admin refuses a non platform admin
select throws_ok($$select public.ops_metrics_admin()$$, '42501', null, 'ops_metrics_admin refuses a member who is not a platform admin');
select throws_ok($$select public.ops_status_refresh_service()$$, '42501', null, 'a member cannot run the refresh');
select throws_ok($$select public.ops_purge_inbox_service(30)$$, '42501', null, 'a member cannot run the purge');
select throws_ok($$select public.ops_metrics_service()$$, '42501', null, 'a member cannot read the service metrics');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-0000000000f3', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true); -- S6 B4: a platform admin needs aal2 and a fresh totp
select lives_ok($$select public.ops_metrics_admin()$$, 'a platform admin reads the metrics');
select is(jsonb_typeof(public.ops_metrics_admin() -> 'tool_call_p95_seconds'), 'null', 'tool call P95 is null: Not measured yet');
select ok(position('f1111111' in public.ops_metrics_admin()::text) = 0, 'metrics are aggregates: no tenant id in them');
reset role;

-- ------------------------------------------------------------ hysteresis through the refresh
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, state, received_at, next_attempt_at)
values ('phonic', 'ops-due-1', 'conversation.ended', '{}', 'event', 'pending', now() - interval '10 minutes', now() - interval '10 minutes');

select public.ops_status_refresh_service();
select is((select delayed from public.ops_status where scope = 'global'), false, 'one bad evaluation: not Delayed yet');
select is((select bad_streak from public.ops_status where scope = 'global'), 1, 'one bad evaluation counted');
select public.ops_status_refresh_service();
select is((select delayed from public.ops_status where scope = 'global'), true, 'two bad evaluations in a row: Delayed');

-- Every member now sees Delayed, through the global scope.
set local role authenticated;
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000000f2","role":"authenticated"}';
select is((select delayed from public.ops_tenant_status('f2222222-2222-4222-8222-222222222222')), true, 'a global delay reaches every tenant');
reset role;

update public.webhook_inbox set state = 'processed', processed_at = now() where dedupe_key = 'ops-due-1';
select public.ops_status_refresh_service();
select is((select delayed from public.ops_status where scope = 'global'), true, 'one good evaluation does not clear');
select public.ops_status_refresh_service();
select is((select delayed from public.ops_status where scope = 'global'), false, 'two good evaluations clear');

-- ------------------------------------------------------------ dead rows: per tenant, never for a row with no tenant
-- Dead the way production kills them: enqueue, claim, then a permanent failure through inbox_fail (the tenant is
-- written only when the worker had resolved one).
select public.inbox_enqueue('phonic', 'ops-dead-null', null, 'conversation.ended', '{}', 'event');
select public.inbox_fail(w.id, 'event_without_agent', true, w.claim_token, null)
from public.inbox_claim(10, 60, 'event') w where w.dedupe_key = 'ops-dead-null';
select public.ops_status_refresh_service();
select public.ops_status_refresh_service();
select is((select count(*)::integer from public.ops_status where tenant_id is not null), 0, 'a dead row with no tenant delays no tenant');

select public.inbox_enqueue('phonic', 'ops-dead-a', null, 'conversation.ended', '{}', 'event');
select public.inbox_fail(w.id, 'snapshot_rejected_23514', true, w.claim_token, 'f1111111-1111-4111-8111-111111111111')
from public.inbox_claim(10, 60, 'event') w where w.dedupe_key = 'ops-dead-a';
select public.ops_status_refresh_service();
select public.ops_status_refresh_service();
select is((select delayed from public.ops_status where tenant_id = 'f1111111-1111-4111-8111-111111111111'), true, 'a tenant with a dead event row is Delayed after two evaluations');
select is((select count(*)::integer from public.ops_status where tenant_id = 'f2222222-2222-4222-8222-222222222222'), 0, 'the other tenant is not');
select is((select count(*)::integer from public.billing_alerts where tenant_id = 'f1111111-1111-4111-8111-111111111111'
           and dedupe_key = 'inbox_dead:phonic:snapshot_rejected_23514:' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD') || ':f1111111-1111-4111-8111-111111111111'),
  1, 'a lost call of a business tells staff once');

-- ------------------------------------------------------------ purge
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, state, received_at, processed_at)
values ('phonic', 'ops-old', 'conversation.ended', '{"scrubbed":true}', 'event', 'processed', now() - interval '32 days', now() - interval '31 days'),
       ('phonic', 'ops-new', 'conversation.ended', '{"scrubbed":true}', 'event', 'processed', now() - interval '2 days', now() - interval '1 day');
select is(public.ops_purge_inbox_service(30), 1, 'one processed row older than 30 days purged');
select is((select count(*)::integer from public.webhook_inbox where dedupe_key in ('ops-old', 'ops-new')), 1, 'the newer processed row is kept');
select is((select count(*)::integer from public.webhook_inbox where state = 'dead'), 2, 'dead rows are never purged');

-- ------------------------------------------------------------ boundaries (now() is fixed inside the transaction, so ages are exact)
delete from public.webhook_inbox;
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, state, next_attempt_at)
values ('phonic', 'ops-edge-300', 'conversation.ended', '{}', 'event', 'pending', now() - interval '300 seconds');
select is((public.ops_status_refresh_service() ->> 'bad')::boolean, false, 'oldest due row at 300 s is normal');
update public.webhook_inbox set next_attempt_at = now() - interval '301 seconds';
select is((public.ops_status_refresh_service() ->> 'bad')::boolean, true, 'oldest due row at 301 s is bad');

delete from public.webhook_inbox;
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, state, received_at, processed_at)
select 'phonic', 'ops-lag-' || g, 'conversation.ended', '{}', 'event', 'processed',
       now() - interval '1 minute' - interval '180 seconds', now() - interval '1 minute'
from generate_series(1, 5) g;
select is((public.ops_status_refresh_service() ->> 'bad')::boolean, false, 'lag P95 of 180 s with 5 samples is normal');
update public.webhook_inbox set received_at = processed_at - interval '181 seconds';
select is((public.ops_status_refresh_service() ->> 'bad')::boolean, true, 'lag P95 of 181 s with 5 samples is bad');
delete from public.webhook_inbox where dedupe_key = 'ops-lag-5';
select is((public.ops_status_refresh_service() ->> 'bad')::boolean, false, 'lag P95 over the limit with only 4 samples is never bad');
update public.webhook_inbox set received_at = processed_at - interval '600 seconds';
select is((public.ops_status_refresh_service() ->> 'bad')::boolean, false, '4 samples at 600 s are never bad');

-- Two good evaluations clear a Delayed queue (one is not enough).
delete from public.ops_status;
delete from public.webhook_inbox;
insert into public.ops_status (scope, delayed, bad_streak, since) values ('global', true, 2, now() - interval '1 hour');
select public.ops_status_refresh_service();
select is((select delayed from public.ops_status where scope = 'global'), true, 'after one good evaluation it stays Delayed');
select public.ops_status_refresh_service();
select is((select delayed from public.ops_status where scope = 'global'), false, 'after two good evaluations it is cleared');

-- Staff metrics carry the unmapped count of the last reconcile run.
insert into public.provider_sync_state (provider, scope, cursor_at, last_run_at, last_unmapped)
values ('phonic', 'conversations:proj_ops', now(), now(), 3);
select is((select (p ->> 'unmapped')::integer from jsonb_array_elements(public.ops_metrics_service() -> 'reconcile' -> 'projects') p where p ->> 'scope' = 'conversations:proj_ops'), 3, 'staff metrics show the unmapped count per project');

-- ------------------------------------------------------------ flood control, and an alert trigger that failed
insert into public.tenants (id, slug, name, status)
select ('f9999999-9999-4999-8999-99999999999' || g)::uuid, 'ops-many-' || g, 'Ops Many ' || g || ' (synthetic)', 'active' from generate_series(1, 6) g;
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, state, tenant_id, last_error)
select 'phonic', 'ops-many-' || g, 'conversation.ended', '{"scrubbed":true}', 'event', 'dead', ('f9999999-9999-4999-8999-99999999999' || g)::uuid, 'ops_many'
from generate_series(1, 6) g;
select private.trigger_failed('ops_test', '22000');
select private.trigger_failed('ops_test', '22000');
select public.ops_status_refresh_service();
select public.ops_status_refresh_service();
select is((select string_agg(coalesce(tenant_id::text, 'none') || ' ' || split_part(dedupe_key, ':', 5), ',') from public.billing_alerts where dedupe_key like 'inbox_dead:phonic:ops_many:%'),
  'none many', '6 businesses, one code: one :many row, none named');
select is((select count(*)::integer from public.billing_alerts where dedupe_key like 'trigger_failed:ops_test:22000:%'), 1, 'trigger_failed twice, two refreshes: one alert');
select has_index('public', 'webhook_inbox', 'webhook_inbox_dead_idx', 'index for the dead rows the refresh reads');

select * from finish();
rollback;
