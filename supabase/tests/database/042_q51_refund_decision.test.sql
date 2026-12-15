-- Q51 (migration 20261215090000): the setup fee refund is decided by a platform admin on today's facts.
-- Truth table through the real write path (apply_call_snapshot), none / unknown with the record-complete rule, the three
-- admin moves (confirm, approve with a facts key, reopen), the admin review read, grants and audit. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(59);

insert into auth.users (id, email, aud, role) values
  ('a1000000-0000-4000-8000-000000051001', 'owner@q51.synthetic.test', 'authenticated', 'authenticated'),
  ('a1000000-0000-4000-8000-000000051002', 'manager@q51.synthetic.test', 'authenticated', 'authenticated'),
  ('d1000000-0000-4000-8000-000000051003', 'admin@q51.synthetic.test', 'authenticated', 'authenticated'),
  ('d1000000-0000-4000-8000-000000051004', 'admin2@q51.synthetic.test', 'authenticated', 'authenticated');
insert into public.platform_admins (user_id) values ('d1000000-0000-4000-8000-000000051003'), ('d1000000-0000-4000-8000-000000051004');
insert into public.tenants (id, slug, name, status) values
  ('a5100000-0000-4000-8000-000000000001', 'q51-table', 'Q51 Table (synthetic)', 'active'),
  ('a5100000-0000-4000-8000-000000000002', 'q51-none', 'Q51 None (synthetic)', 'active'),
  ('a5100000-0000-4000-8000-000000000003', 'q51-noagent', 'Q51 No Agent (synthetic)', 'active'),
  ('a5100000-0000-4000-8000-000000000004', 'q51-deleted', 'Q51 Deleted (synthetic)', 'active'),
  ('a5100000-0000-4000-8000-000000000005', 'q51-confirm', 'Q51 Confirm (synthetic)', 'active'),
  ('a5100000-0000-4000-8000-000000000006', 'q51-approve', 'Q51 Approve (synthetic)', 'active'),
  ('a5100000-0000-4000-8000-000000000007', 'q51-reopen', 'Q51 Reopen (synthetic)', 'active'),
  ('a5100000-0000-4000-8000-000000000008', 'q51-other', 'Q51 Other (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role) values
  ('a5100000-0000-4000-8000-000000000005', 'a1000000-0000-4000-8000-000000051001', 'owner'),
  ('a5100000-0000-4000-8000-000000000005', 'a1000000-0000-4000-8000-000000051002', 'manager');
-- One agent per business except q51-noagent (complete by definition).
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name)
select ('ae100000-0000-4000-8000-00000000000' || i)::uuid, ('a5100000-0000-4000-8000-00000000000' || i)::uuid, 'proj_q51_' || i, 'agent_q51_' || i, 'Q51 agent ' || i
from generate_series(1, 8) i where i <> 3;

-- A paid business whose window ended 3 hours ago (settle time of 2 hours is over), paid 15 days ago. Returns the refund row id.
create function pg_temp.paid(p_i integer) returns uuid language plpgsql as $f$
declare v_t uuid := ('a5100000-0000-4000-8000-00000000000' || p_i)::uuid; v_n text := 'q51' || p_i;
begin
  perform public.billing_link_customer(v_t, 'cus_' || v_n);
  perform public.billing_record_checkout_terms(v_t, 59900);
  perform public.billing_apply_subscription('cus_' || v_n, 'sub_' || v_n, 'standard', 'active', false, false, now() - interval '15 days', now() + interval '15 days', null, now());
  perform public.billing_record_first_payment('cus_' || v_n, 'sub_' || v_n, 'in_' || v_n, 'pi_' || v_n, 'ch_' || v_n, 'usd', 59900, 0, 89800, 0, now());
  update public.billing_payments set paid_at = now() - interval '15 days' where tenant_id = v_t;
  update public.setup_fee_refunds set window_ends_at = now() - interval '3 hours' where tenant_id = v_t;
  return (select id from public.setup_fee_refunds where tenant_id = v_t);
end $f$;
-- A call through the real write path.
create function pg_temp.snap(p_i integer, p_conv text, p_call jsonb) returns uuid language sql as $f$
  select public.apply_call_snapshot(('a5100000-0000-4000-8000-00000000000' || p_i)::uuid, ('ae100000-0000-4000-8000-00000000000' || p_i)::uuid,
    'q51-' || p_conv, p_call, '[]'::jsonb, true, now())
$f$;
-- A completed call of 60 seconds, started a day before the window end, from a caller; p_over replaces fields.
create function pg_temp.call(p_over jsonb default '{}') returns jsonb language sql as $f$
  select jsonb_build_object('status', 'completed', 'started_at', now() - interval '2 days', 'duration_seconds', 60,
    'caller_e164', '+15550001001', 'dialed_e164', '+15550009999') || p_over
$f$;
create function pg_temp.key(p_i integer) returns text language sql as $f$
  select private.first_real_call(('a5100000-0000-4000-8000-00000000000' || p_i)::uuid) ->> 'facts_key'
$f$;
create function pg_temp.result(p_i integer) returns text language sql as $f$
  select private.first_real_call(('a5100000-0000-4000-8000-00000000000' || p_i)::uuid) ->> 'result'
$f$;
create function pg_temp.as_admin(p_who text, p_fresh boolean) returns void language plpgsql as $f$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_who, 'role', 'authenticated', 'iat', extract(epoch from now())::bigint,
    'aal', case when p_fresh then 'aal2' else 'aal1' end,
    'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
end $f$;
grant execute on function pg_temp.as_admin(text, boolean) to public;
create function pg_temp.as_owner() returns void language plpgsql as $f$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', 'a1000000-0000-4000-8000-000000051001', 'role', 'authenticated')::text, true);
end $f$;
grant execute on function pg_temp.as_owner() to public;

-- ------------------------------------------------------------ 1. the truth table, row by row (business 1)
select pg_temp.paid(1);
update public.tenants set voicemail_number = '+15550007777' where id = 'a5100000-0000-4000-8000-000000000001';
insert into public.phone_numbers (tenant_id, public_number, forwarding_did) values
  ('a5100000-0000-4000-8000-000000000001', '+15550006666', '+15550005555');
insert into public.transfer_destinations (tenant_id, label, phone_e164) values
  ('a5100000-0000-4000-8000-000000000001', 'Owner cell', '+15550004444');
select pg_temp.snap(1, 'ok', pg_temp.call());
select pg_temp.snap(1, 'ten', pg_temp.call('{"duration_seconds": 10}'));
select pg_temp.snap(1, 'nine', pg_temp.call('{"duration_seconds": 9}'));
select pg_temp.snap(1, 'failed5', pg_temp.call('{"status": "failed", "duration_seconds": 5}'));
select pg_temp.snap(1, 'atw', pg_temp.call(jsonb_build_object('started_at', (select window_ends_at from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000001'))));
select pg_temp.snap(1, 'late', pg_temp.call('{"started_at": "2099-01-01T00:00:00Z"}'));
select pg_temp.snap(1, 'spam', pg_temp.call());
update public.calls set disposition = 'spam' where provider_conversation_id = 'q51-spam';
select pg_temp.snap(1, 'failed', pg_temp.call('{"status": "failed"}'));
select pg_temp.snap(1, 'inprog', pg_temp.call('{"status": "in_progress"}'));
select pg_temp.snap(1, 'nostart', jsonb_build_object('status', 'completed', 'duration_seconds', 60, 'caller_e164', '+15550001001', 'dialed_e164', '+15550009999'));
update public.calls set created_at = now() - interval '2 days' where provider_conversation_id = 'q51-nostart';
select pg_temp.snap(1, 'nodur', jsonb_build_object('status', 'completed', 'started_at', now() - interval '2 days', 'caller_e164', '+15550001001', 'dialed_e164', '+15550009999'));
select pg_temp.snap(1, 'nocaller', pg_temp.call() - 'caller_e164');
select pg_temp.snap(1, 'withheld', pg_temp.call('{"caller_withheld": true}') - 'caller_e164');
select pg_temp.snap(1, 'ownpub', pg_temp.call('{"caller_e164": "+15550006666"}'));
select pg_temp.snap(1, 'owndid', pg_temp.call('{"caller_e164": "+15550005555"}'));
select pg_temp.snap(1, 'ownxfer', pg_temp.call('{"caller_e164": "+15550004444"}'));
select pg_temp.snap(1, 'ownvm', pg_temp.call('{"caller_e164": "+15550007777"}'));
select pg_temp.snap(1, 'prepay', pg_temp.call(jsonb_build_object('started_at', now() - interval '16 days')));
select pg_temp.snap(1, 'removed', pg_temp.call());
update public.calls set recording_state = 'deleted' where provider_conversation_id = 'q51-removed';
select pg_temp.snap(1, 'nodial', pg_temp.call() - 'dialed_e164');
select results_eq($$select substr(c.provider_conversation_id, 5), x.class, x.labels::text
                    from private.first_real_call_candidates('a5100000-0000-4000-8000-000000000001') x
                    join public.calls c on c.id = x.call_id order by 1$$,
  $$values ('failed'::text, 'undecided'::text, '{}'::text), ('inprog', 'undecided', '{}'), ('nocaller', 'candidate', '{no_caller_id}'),
           ('nodial', 'candidate', '{no_number_dialled}'), ('nodur', 'undecided', '{}'), ('nostart', 'undecided', '{}'),
           ('ok', 'candidate', '{}'), ('owndid', 'candidate', '{own_number}'), ('ownpub', 'candidate', '{own_number}'),
           ('ownvm', 'candidate', '{own_number}'), ('ownxfer', 'candidate', '{own_number}'), ('prepay', 'candidate', '{before_payment}'),
           ('removed', 'candidate', '{details_removed}'), ('ten', 'candidate', '{}'), ('withheld', 'candidate', '{no_caller_id}')$$,
  'truth table: candidates, undecided and their labels (a call at the window end, a late call, 9 seconds, spam are absent)');
select is(pg_temp.result(1), 'unknown', 'truth table: a business with candidates answers unknown, never live');
select is((private.first_real_call('a5100000-0000-4000-8000-000000000001') -> 'candidates')::text !~ 'q51-', true, 'the answer carries ids, not conversation names');

-- ------------------------------------------------------------ 2. none needs a complete record (business 2 has an agent, business 3 none)
select pg_temp.paid(2);
select pg_temp.paid(3);
select is(pg_temp.result(2), 'unknown', 'zero calls but no reconcile cursor: unknown');
insert into public.provider_sync_state (provider, scope, cursor_at) values
  ('phonic', 'conversations:proj_q51_2', (select window_ends_at - interval '1 hour' from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000002'));
select is(pg_temp.result(2), 'unknown', 'zero calls, cursor one hour before the window end: unknown');
update public.provider_sync_state set cursor_at = (select window_ends_at from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000002')
  where scope = 'conversations:proj_q51_2';
select is(pg_temp.result(2), 'none', 'zero calls, cursor at the window end: none');
insert into public.webhook_inbox (provider, dedupe_key, event_type, tenant_id, payload, state)
  values ('phonic', 'q51-dead', 'call.ended', 'a5100000-0000-4000-8000-000000000002', '{}'::jsonb, 'dead');
select is(pg_temp.result(2), 'unknown', 'zero calls but a dead inbox row of the business since payment: unknown');
update public.webhook_inbox set state = 'processed' where dedupe_key = 'q51-dead';
select is(pg_temp.result(2), 'none', 'the inbox row finished: none again');
select is(pg_temp.result(3), 'none', 'a business with no agent and zero calls: none');

-- ------------------------------------------------------------ row 8: a deleted conversation with no call row counts
select pg_temp.paid(4);
insert into public.provider_sync_state (provider, scope, cursor_at) values ('phonic', 'conversations:proj_q51_4', now());
select is(pg_temp.result(4), 'none', 'row 8 control: nothing deleted, complete: none');
insert into public.deleted_conversations (tenant_id, provider_conversation_id) values ('a5100000-0000-4000-8000-000000000004', 'q51-gone');
select results_eq($$select (private.first_real_call('a5100000-0000-4000-8000-000000000004') ->> 'deleted')::int, pg_temp.result(4)$$,
  $$values (1, 'unknown'::text)$$, 'row 8: a deleted conversation with no call row is counted and the answer is unknown');

-- ------------------------------------------------------------ grants
select is((select array_agg(has_function_privilege(r, f, 'execute') order by r)
           from unnest(array['anon', 'authenticated']) r,
                unnest(array['public.billing_confirm_first_call(uuid, text, uuid)']) f),
  array[false, true], 'confirm: authenticated may call it, anon may not');
select is((select count(*)::int from unnest(array['private.first_real_call_candidates(uuid)', 'private.first_real_call(uuid)']) f
           where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute')), 0,
  'the truth table functions are not reachable by a client');
select is(to_regprocedure('public.billing_approve_refund(uuid, text)') is null, true, 'the old two argument approval is gone');

-- ------------------------------------------------------------ 4. confirm (business 5, proposed)
select pg_temp.paid(5);
select pg_temp.paid(8);
select public.refund_transition((select id from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000005'), 'eligible', 'proposed', '{"completed_calls": 1}'::jsonb);
select pg_temp.snap(5, 'c-nine', pg_temp.call('{"duration_seconds": 9}'));
select pg_temp.snap(5, 'c-atw', pg_temp.call(jsonb_build_object('started_at', (select window_ends_at from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000005'))));
select pg_temp.snap(5, 'c-real', pg_temp.call());
select pg_temp.snap(8, 'o-real', pg_temp.call());
select set_config('t.other', (select id::text from public.calls where provider_conversation_id = 'q51-o-real'), false);
select set_config('t.nine', (select id::text from public.calls where provider_conversation_id = 'q51-c-nine'), false);
select set_config('t.atw', (select id::text from public.calls where provider_conversation_id = 'q51-c-atw'), false);
select set_config('t.real', (select id::text from public.calls where provider_conversation_id = 'q51-c-real'), false);
select set_config('t.rid5', (select id::text from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000005'), false);
select pg_temp.as_admin('a1000000-0000-4000-8000-000000051001', true);
select throws_ok($$select public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.real')::uuid)$$, '42501', null,
  'confirm: an owner is refused');
select pg_temp.as_admin('a1000000-0000-4000-8000-000000051002', true);
select throws_ok($$select public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.real')::uuid)$$, '42501', null,
  'confirm: a manager is refused');
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', false);
select throws_ok($$select public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.real')::uuid)$$, '42501', null,
  'confirm: an admin without a fresh code is refused');
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.nine')::uuid), false, 'confirm: a 9 second call is refused');
select is(public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.atw')::uuid), false, 'confirm: a call at exactly the window end is refused');
select is(public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.other')::uuid), false, 'confirm: another business''s call is refused');
select throws_ok($$select public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'eligible', current_setting('t.real')::uuid)$$, '22023', null,
  'confirm: only a proposed or held row can be confirmed');
reset role;
-- Before the window end plus the settle time nothing can be confirmed (the settle time is 2 hours).
update public.setup_fee_refunds set window_ends_at = now() - interval '1 hour' where tenant_id = 'a5100000-0000-4000-8000-000000000005';
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.real')::uuid), false, 'confirm: not before the window end plus settle time');
reset role;
update public.setup_fee_refunds set window_ends_at = now() - interval '3 hours' where tenant_id = 'a5100000-0000-4000-8000-000000000005';
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.real')::uuid), true, 'confirm: a real candidate of this business ends the refund');
select is(public.billing_confirm_first_call(current_setting('t.rid5')::uuid, 'proposed', current_setting('t.real')::uuid), false, 'confirm: the second admin reads it stale');
reset role;
select results_eq($$select state, first_real_call_id::text, decided_by::text, (decided_at is not null) from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000005'$$,
  $$values ('ended_live'::text, (select id::text from public.calls where provider_conversation_id = 'q51-c-real'), 'd1000000-0000-4000-8000-000000051003'::text, true)$$,
  'confirm: ended_live with the named call and the admin recorded');

-- ------------------------------------------------------------ 6. reopen (business 5 now ended_live)
select pg_temp.as_admin('a1000000-0000-4000-8000-000000051001', true);
select throws_ok($$select public.billing_reopen_refund(current_setting('t.rid5')::uuid, 'ended_live')$$, '42501', null, 'reopen: an owner is refused');
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select throws_ok($$select public.billing_reopen_refund(current_setting('t.rid5')::uuid, 'proposed')$$, '22023', null, 'reopen: only ended_live or canceled');
select is(public.billing_reopen_refund(current_setting('t.rid5')::uuid, 'canceled'), false, 'reopen: a stale from state gives false');
reset role;
update public.setup_fee_refunds set stripe_refund_id = 're_q51_old', evidence = '{"x": 1}'::jsonb, proposed_at = now() - interval '1 day' where tenant_id = 'a5100000-0000-4000-8000-000000000005';
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_reopen_refund(current_setting('t.rid5')::uuid, 'ended_live'), true, 'reopen: ended_live goes back');
reset role;
select results_eq($$select state, first_real_call_id, stripe_refund_id, proposed_at, decided_by, decided_at, evidence::text from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000005'$$,
  $$values ('eligible'::text, null::uuid, null::text, null::timestamptz, null::uuid, null::timestamptz, '{}'::text)$$,
  'reopen: eligible with the decision''s fields cleared');
select is(public.refund_transition(current_setting('t.rid5')::uuid, 'eligible', 'proposed', '{"completed_calls": 1}'::jsonb), true, 'reopen: the job proposes it again');
select ok((select proposed_at from public.setup_fee_refunds where id = current_setting('t.rid5')::uuid) > now() - interval '1 minute', 'reopen: with a new proposal time (so a new alert key)');
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_decline_refund(current_setting('t.rid5')::uuid, 'proposed'), true, 'canceled: an admin declines');
select is(public.billing_reopen_refund(current_setting('t.rid5')::uuid, 'canceled'), true, 'reopen: canceled goes back (today it is final)');
reset role;
select is((select state from public.setup_fee_refunds where id = current_setting('t.rid5')::uuid), 'eligible', 'reopen: eligible again');

-- disputed, already refunded and amount 0 go to held; submitted and succeeded refuse (business 7)
select pg_temp.paid(7);
select set_config('t.rid7', (select id::text from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000007'), false);
update public.setup_fee_refunds set state = 'canceled' where id = current_setting('t.rid7')::uuid;
update public.billing_payments set disputed = true where tenant_id = 'a5100000-0000-4000-8000-000000000007';
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_reopen_refund(current_setting('t.rid7')::uuid, 'canceled'), true, 'reopen: a disputed payment still reopens');
reset role;
select results_eq($$select state, hold_reason from public.setup_fee_refunds where id = current_setting('t.rid7')::uuid$$, $$values ('held'::text, 'disputed'::text)$$, 'reopen: a disputed payment goes to held, disputed');
update public.setup_fee_refunds set state = 'canceled', hold_reason = null where id = current_setting('t.rid7')::uuid;
update public.billing_payments set disputed = false, amount_refunded_cents = 100 where tenant_id = 'a5100000-0000-4000-8000-000000000007';
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select public.billing_reopen_refund(current_setting('t.rid7')::uuid, 'canceled');
reset role;
select results_eq($$select state, hold_reason from public.setup_fee_refunds where id = current_setting('t.rid7')::uuid$$, $$values ('held'::text, 'already_refunded'::text)$$, 'reopen: a refund already made goes to held, already_refunded');
update public.setup_fee_refunds set state = 'canceled', hold_reason = null, amount_cents = 0 where id = current_setting('t.rid7')::uuid;
update public.billing_payments set amount_refunded_cents = 0 where tenant_id = 'a5100000-0000-4000-8000-000000000007';
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select public.billing_reopen_refund(current_setting('t.rid7')::uuid, 'canceled');
reset role;
select results_eq($$select state, hold_reason from public.setup_fee_refunds where id = current_setting('t.rid7')::uuid$$, $$values ('held'::text, 'manual'::text)$$, 'reopen: an amount of 0 goes to held, manual');
update public.setup_fee_refunds set state = 'submitted', hold_reason = null where id = current_setting('t.rid7')::uuid;
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select throws_ok($$select public.billing_reopen_refund(current_setting('t.rid7')::uuid, 'submitted')$$, '22023', null, 'reopen: a submitted refund cannot be reopened');
reset role;
update public.setup_fee_refunds set state = 'succeeded' where id = current_setting('t.rid7')::uuid;
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select throws_ok($$select public.billing_reopen_refund(current_setting('t.rid7')::uuid, 'succeeded')$$, '22023', null, 'reopen: a succeeded refund cannot be reopened');
reset role;

-- ------------------------------------------------------------ 5. approve carries the facts key (business 6)
select pg_temp.paid(6);
insert into public.provider_sync_state (provider, scope, cursor_at) values ('phonic', 'conversations:proj_q51_6', now());
select set_config('t.rid6', (select id::text from public.setup_fee_refunds where tenant_id = 'a5100000-0000-4000-8000-000000000006'), false);
select public.refund_transition(current_setting('t.rid6')::uuid, 'eligible', 'proposed', '{"completed_calls": 0}'::jsonb);
select set_config('t.k0', pg_temp.key(6), false);
select is(current_setting('t.k0') is not null and length(current_setting('t.k0')) = 32, true, 'approve: the facts key is an md5');
-- a call arrives late (before the window, after the proposal): the key changes
select pg_temp.snap(6, 'late-candidate', pg_temp.call());
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_approve_refund(current_setting('t.rid6')::uuid, 'proposed', current_setting('t.k0')), false, 'approve: an old key after a late call gives false');
reset role;
select is((select state from public.setup_fee_refunds where id = current_setting('t.rid6')::uuid), 'proposed', 'approve: nothing was saved');
-- one candidate swapped for another
select set_config('t.k1', pg_temp.key(6), false);
update public.calls set duration_seconds = 5 where provider_conversation_id = 'q51-late-candidate';
select pg_temp.snap(6, 'swap-candidate', pg_temp.call());
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_approve_refund(current_setting('t.rid6')::uuid, 'proposed', current_setting('t.k1')), false, 'approve: a swapped candidate gives false');
reset role;
-- a new undecided call
select set_config('t.k2', pg_temp.key(6), false);
select pg_temp.snap(6, 'new-undecided', pg_temp.call('{"status": "in_progress"}'));
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_approve_refund(current_setting('t.rid6')::uuid, 'proposed', current_setting('t.k2')), false, 'approve: a new undecided call gives false');
reset role;
-- a changed amount
select set_config('t.k3', pg_temp.key(6), false);
update public.setup_fee_refunds set amount_cents = amount_cents + 1 where id = current_setting('t.rid6')::uuid;
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_approve_refund(current_setting('t.rid6')::uuid, 'proposed', current_setting('t.k3')), false, 'approve: a changed amount gives false');
reset role;
select set_config('t.k4', pg_temp.key(6), false);
select pg_temp.as_admin('a1000000-0000-4000-8000-000000051001', true);
select throws_ok($$select public.billing_approve_refund(current_setting('t.rid6')::uuid, 'proposed', current_setting('t.k4'))$$, '42501', null, 'approve: an owner is refused');
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', false);
select throws_ok($$select public.billing_approve_refund(current_setting('t.rid6')::uuid, 'proposed', current_setting('t.k4'))$$, '42501', null, 'approve: an admin without a fresh code is refused');
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.billing_approve_refund(current_setting('t.rid6')::uuid, 'proposed', current_setting('t.k4')), true, 'approve: today''s key approves');
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051004', true);
select is(public.billing_approve_refund(current_setting('t.rid6')::uuid, 'proposed', current_setting('t.k4')), false, 'approve: two admins at once, the second reads it stale');
reset role;
select results_eq($$select state, decided_by::text from public.setup_fee_refunds where id = current_setting('t.rid6')::uuid$$,
  $$values ('approved'::text, 'd1000000-0000-4000-8000-000000051003'::text)$$, 'approve: approved by the first admin');

-- ------------------------------------------------------------ the admin review read (business 1 has many candidates)
select pg_temp.as_admin('a1000000-0000-4000-8000-000000051001', true);
select is(public.platform_refund_review('a5100000-0000-4000-8000-000000000001'), '{"error": "not_found"}'::jsonb, 'review: an owner gets not_found');
select pg_temp.as_admin('d1000000-0000-4000-8000-000000051003', true);
select is(public.platform_refund_review('a5100000-0000-4000-8000-000000000001') ->> 'result', 'unknown', 'review: the answer is read live');
select is(jsonb_array_length(public.platform_refund_review('a5100000-0000-4000-8000-000000000001') -> 'candidates'), 11, 'review: the candidates are listed (11 of the table above)');
select is(public.platform_refund_review('a5100000-0000-4000-8000-000000000001')::text ~ '\+1555|summary|transcript|q51-', false, 'review: no caller number, summary, transcript or conversation name');
select is(public.platform_refund_review('a5100000-0000-4000-8000-000000000002') ->> 'result', 'none', 'review: none when there is nothing to look at');
reset role;

-- ------------------------------------------------------------ audit: ids and enums only
select is((select count(*)::int from public.audit_log
           where action in ('billing.refund_first_call_confirmed', 'billing.refund_reopened', 'billing.refund_approved', 'platform.refund_review_viewed')
             and metadata::text ~ '(\m(cus|pi|in|sub|ch|re)_[A-Za-z0-9]|@|\+1555)'), 0, 'audit: ids and enums only');
select ok((select count(*) from public.audit_log where action = 'billing.refund_first_call_confirmed' and tenant_id::text like 'a5100000%') = 1
          and (select count(*) from public.audit_log where action = 'billing.refund_reopened' and tenant_id::text like 'a5100000%') >= 5, 'audit: confirm and every reopen left a row');

select * from finish();
rollback;
