-- Security review fixes (migration 0300): audited follow-up RPC, least privilege, append-only
-- audit under TRUNCATE, dead-letter scrubbing, requeue of dead events, poison-lease handling.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(22);

insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-00000000000a', 'owner-a@synthetic.test', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-00000000000c', 'staff-a@synthetic.test', 'authenticated', 'authenticated'),
  ('b0000000-0000-4000-8000-00000000000a', 'owner-b@synthetic.test', 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-111111111111', 'alpha-builders', 'Alpha Builders (synthetic)', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'bravo-roofing', 'Bravo Roofing (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000a', 'owner'),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000c', 'staff'),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-00000000000a', 'owner');
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'proj_a', 'agent_a', 'alpha-receptionist', 'active'),
  ('bbbbbbbb-0000-4000-8000-00000000000b', '22222222-2222-4222-8222-222222222222', 'proj_b', 'agent_b', 'bravo-receptionist', 'active');
insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status) values
  ('c1000000-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_hard-a-1', 'completed'),
  ('c2000000-0000-4000-8000-00000000000b', '22222222-2222-4222-8222-222222222222', 'bbbbbbbb-0000-4000-8000-00000000000b', 'conv_hard-b-1', 'completed');

-- ------------------------------------------------------------ F2 audited follow-up RPC
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.set_follow_up_status('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-00000000000a', 'needs_action'),
  true, 'staff member can set follow-up on own tenant call');
select is((select follow_up_status from public.calls where id = 'c1000000-0000-4000-8000-00000000000a'), 'needs_action',
  'status changed');
select is(public.set_follow_up_status('22222222-2222-4222-8222-222222222222', 'c2000000-0000-4000-8000-00000000000b', 'done'),
  false, 'cannot target another tenant (not a member)');
select is(public.set_follow_up_status('11111111-1111-4111-8111-111111111111', 'c2000000-0000-4000-8000-00000000000b', 'done'),
  false, 'cannot smuggle another tenant call id under own tenant');
select throws_ok($$select public.set_follow_up_status('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-00000000000a', 'archived')$$,
  '22023', null, 'invalid status rejected');
select throws_ok($$update public.calls set follow_up_status = 'done'$$, '42501', null, 'no direct UPDATE grant');
select throws_ok($$truncate public.calls$$, '42501', null, 'no TRUNCATE grant on calls');
select throws_ok($$truncate public.audit_log$$, '42501', null, 'no TRUNCATE grant on audit_log');
reset role;
select is((select follow_up_status from public.calls where id = 'c2000000-0000-4000-8000-00000000000b'), 'none',
  'tenant B call untouched');
select results_eq($$select actor_user_id::text, action, resource_id, metadata from public.audit_log
                    where resource_id = 'c1000000-0000-4000-8000-00000000000a'$$,
  $$values ('a0000000-0000-4000-8000-00000000000c', 'call.follow_up_status_set', 'c1000000-0000-4000-8000-00000000000a',
            '{"from": "none", "to": "needs_action"}'::jsonb)$$,
  'exactly one audit row, same transaction, attributed to the caller');
select is((select count(*)::int from public.audit_log where resource_id = 'c2000000-0000-4000-8000-00000000000b'), 0,
  'failed attempts write no audit row');

set local role anon;
select throws_ok($$select public.set_follow_up_status('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-00000000000a', 'done')$$,
  '42501', null, 'anon cannot execute the RPC');
reset role;

select throws_ok($$truncate public.audit_log$$, '42501', null, 'audit_log refuses TRUNCATE even for the owner role');

-- ------------------------------------------------------------ F3 dead-letter scrub + requeue
select is(public.inbox_enqueue('phonic', 'conversation.ended:conv_hard-x-1', 'msg_1', 'conversation.ended',
  '{"event_type":"conversation.ended","data":{"conversation":{"id":"conv_hard-x-1","summary":"caller PII"}}}'::jsonb),
  'inserted', 'first delivery inserted');
select is(public.inbox_enqueue('phonic', 'conversation.ended:conv_hard-x-1', 'msg_1', 'conversation.ended', '{}'::jsonb),
  'duplicate', 'redelivery of a live event is a duplicate');
select is((select count(*)::int from public.inbox_claim(10, 60) where dedupe_key = 'conversation.ended:conv_hard-x-1'), 1, 'claimed');
select is(public.inbox_fail((select id from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_hard-x-1'), 'unmapped_agent', true),
  'dead'::public.inbox_state, 'permanent failure dead-letters');
select is((select payload from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_hard-x-1'),
  '{"event_type": "conversation.ended", "dedupe_key": "conversation.ended:conv_hard-x-1", "scrubbed": true}'::jsonb,
  'dead row keeps routing metadata only (no caller data)');
select is(public.inbox_enqueue('phonic', 'conversation.ended:conv_hard-x-1', 'msg_2', 'conversation.ended', '{"event_type":"conversation.ended"}'::jsonb),
  'requeued', 'redelivery after dead-letter requeues instead of being dropped');
select results_eq($$select state::text, attempts, delivery_id from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_hard-x-1'$$,
  $$values ('pending', 0, 'msg_2')$$, 'requeued row is pending with attempts reset');

-- ------------------------------------------------------------ F5 poison lease
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, state, attempts, locked_until)
values ('phonic', 'conversation.ended:conv_hard-poison', 'conversation.ended', '{"secret":"caller PII"}', 'processing', 8, now() - interval '1 minute');
select is((select count(*)::int from public.inbox_claim(10, 60) where dedupe_key = 'conversation.ended:conv_hard-poison'), 0,
  'expired lease at max attempts is not reclaimed');
select results_eq($$select state::text, last_error, payload ? 'secret' from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_hard-poison'$$,
  $$values ('dead', 'lease_expired_max_attempts', false)$$, 'poison event dead-lettered and scrubbed');

select * from finish();
rollback;
