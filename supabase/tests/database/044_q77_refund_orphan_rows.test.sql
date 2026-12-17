-- Q77 (migration 20261215110000): an unprocessed Phonic inbox row that may carry a call of this business (its own, or one with no
-- business yet), received since the business was created, makes the refund record not complete. recording.copy jobs do not count.
-- inbox_enqueue never sets tenant_id, so every row the check exists for has none. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(12);

insert into auth.users (id, email, aud, role) values
  ('d1000000-0000-4000-8000-000000077003', 'admin@q77.synthetic.test', 'authenticated', 'authenticated');
insert into public.platform_admins (user_id) values ('d1000000-0000-4000-8000-000000077003');
insert into public.tenants (id, slug, name, status, created_at) values
  ('a7700000-0000-4000-8000-000000000001', 'q77-a', 'Q77 A (synthetic)', 'active', now() - interval '20 days'),
  ('a7700000-0000-4000-8000-000000000002', 'q77-b', 'Q77 B (synthetic)', 'active', now() - interval '20 days');
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name) values
  ('ae700000-0000-4000-8000-000000000001', 'a7700000-0000-4000-8000-000000000001', 'proj_q77_a', 'agent_q77_a', 'Q77 agent A');

-- Business A: paid 15 days ago, a proposed refund, the window ended 3 hours ago, no calls, the reconcile cursor at the window end.
select public.billing_link_customer('a7700000-0000-4000-8000-000000000001', 'cus_q77');
select public.billing_record_checkout_terms('a7700000-0000-4000-8000-000000000001', 59900);
select public.billing_apply_subscription('cus_q77', 'sub_q77', 'standard', 'active', false, false, now() - interval '15 days', now() + interval '15 days', null, now());
select public.billing_record_first_payment('cus_q77', 'sub_q77', 'in_q77', 'pi_q77', 'ch_q77', 'usd', 59900, 0, 89800, 0, now());
update public.billing_payments set paid_at = now() - interval '15 days' where tenant_id = 'a7700000-0000-4000-8000-000000000001';
update public.setup_fee_refunds set window_ends_at = now() - interval '3 hours' where tenant_id = 'a7700000-0000-4000-8000-000000000001';
select public.refund_transition((select id from public.setup_fee_refunds where tenant_id = 'a7700000-0000-4000-8000-000000000001'), 'eligible', 'proposed', '{"completed_calls": 0}'::jsonb);
insert into public.provider_sync_state (provider, scope, cursor_at)
  values ('phonic', 'conversations:proj_q77_a', (select window_ends_at from public.setup_fee_refunds where tenant_id = 'a7700000-0000-4000-8000-000000000001'));

-- One inbox row as inbox_enqueue writes it (no business), received p_ago before now. A dead row has its payload scrubbed.
create function pg_temp.row(p_key text, p_state public.inbox_state, p_err text, p_ago interval, p_tenant uuid default null, p_event text default 'conversation.ended')
returns void language sql as $f$
  insert into public.webhook_inbox (provider, dedupe_key, event_type, tenant_id, payload, received_at, state, attempts, last_error)
  values ('phonic', p_key, p_event, p_tenant,
          case when p_state = 'dead' then '{"scrubbed": true}'::jsonb else '{"event_type": "conversation.ended"}'::jsonb end,
          now() - p_ago, p_state, 3, p_err)
$f$;
create function pg_temp.res() returns text language sql as $f$
  select private.first_real_call('a7700000-0000-4000-8000-000000000001') ->> 'result'
$f$;
create function pg_temp.done() returns boolean language sql as $f$
  select (private.first_real_call('a7700000-0000-4000-8000-000000000001') ->> 'complete')::boolean
$f$;

create function pg_temp.as_admin_q77() returns void language plpgsql as $f$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', 'd1000000-0000-4000-8000-000000077003', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint,
    'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
end $f$;
grant execute on function pg_temp.as_admin_q77() to public;

select is(pg_temp.res(), 'none', 'baseline: no calls, a complete record: none');
select set_config('t.none_key', private.first_real_call('a7700000-0000-4000-8000-000000000001') ->> 'facts_key', false);

select pg_temp.row('q77-1', 'pending', null, interval '7 days');
select results_eq($$select pg_temp.res(), pg_temp.done()$$, $$values ('unknown'::text, false)$$, 'q77_pending_orphan_unknown');
delete from public.webhook_inbox;

select pg_temp.row('q77-2', 'failed', 'agent_lookup_failed', interval '7 days');
select is(pg_temp.res(), 'unknown', 'q77_failed_orphan_unknown');
delete from public.webhook_inbox;

select pg_temp.row('q77-3', 'dead', 'lease_expired_max_attempts', interval '7 days');
select results_eq($$select pg_temp.res(), pg_temp.done()$$, $$values ('unknown'::text, false)$$, 'q77_dead_orphan_unknown');
-- The key shown before the row existed is stale now (the admin decides on what the screen showed).
select pg_temp.as_admin_q77();
select is(public.billing_approve_refund((select id from public.setup_fee_refunds where tenant_id = 'a7700000-0000-4000-8000-000000000001'), 'proposed', current_setting('t.none_key')),
  false, 'q77_stale_key: approving on the old none key is refused');
reset role;
select is((select state from public.setup_fee_refunds where tenant_id = 'a7700000-0000-4000-8000-000000000001'), 'proposed', 'q77_stale_key: the row stays proposed');
delete from public.webhook_inbox;

-- Received 17 days ago: after the business was created (20 days ago), before it paid (15 days ago).
select pg_temp.row('q77-4', 'dead', 'lease_expired_max_attempts', interval '17 days');
select is(pg_temp.res(), 'unknown', 'q77_orphan_before_payment_unknown');
delete from public.webhook_inbox;

select pg_temp.row('q77-5a', 'processed', null, interval '7 days');
select pg_temp.row('q77-5b', 'processed', null, interval '7 days', 'a7700000-0000-4000-8000-000000000001');
select is(pg_temp.res(), 'none', 'q77_processed_no_effect');
delete from public.webhook_inbox;

select pg_temp.row('q77-6', 'dead', 'lease_expired_max_attempts', interval '25 days');
select is(pg_temp.res(), 'none', 'q77_before_business_no_effect');
delete from public.webhook_inbox;

select pg_temp.row('q77-7', 'dead', 'lease_expired_max_attempts', interval '7 days', 'a7700000-0000-4000-8000-000000000002');
select is(pg_temp.res(), 'none', 'q77_other_business_no_effect');
delete from public.webhook_inbox;

select pg_temp.row('q77-8a', 'pending', null, interval '7 days', null, 'recording.copy');
select pg_temp.row('q77-8b', 'dead', 'lease_expired_max_attempts', interval '7 days', null, 'recording.copy');
select is(pg_temp.res(), 'none', 'q77_recording_copy_no_effect');
delete from public.webhook_inbox;

select pg_temp.row('q77-9', 'pending', null, interval '7 days', null, 'reconcile.recheck');
select is(pg_temp.res(), 'unknown', 'a reconcile.recheck row still counts (a parked conversation with no call row yet)');

select * from finish();
rollback;
