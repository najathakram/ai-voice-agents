-- Security review fixes (migration 0300): audited follow-up RPC, least privilege, append-only
-- audit under TRUNCATE, dead-letter scrubbing, requeue of dead events, poison-lease handling, and the
-- all-or-nothing list save behind Done and Undo on a Today card.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(37);

insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-00000000000a', 'owner-a@synthetic.test', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-00000000000c', 'staff-a@synthetic.test', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-00000000000d', 'gone-a@synthetic.test', 'authenticated', 'authenticated'),
  ('b0000000-0000-4000-8000-00000000000a', 'owner-b@synthetic.test', 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-111111111111', 'alpha-builders', 'Alpha Builders (synthetic)', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'bravo-roofing', 'Bravo Roofing (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000a', 'owner'),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000c', 'staff'),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-00000000000a', 'owner');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000d', 'staff', false);
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'proj_a', 'agent_a', 'alpha-receptionist', 'active'),
  ('bbbbbbbb-0000-4000-8000-00000000000b', '22222222-2222-4222-8222-222222222222', 'proj_b', 'agent_b', 'bravo-receptionist', 'active');
insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status) values
  ('c1000000-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_hard-a-1', 'completed'),
  ('c2000000-0000-4000-8000-00000000000b', '22222222-2222-4222-8222-222222222222', 'bbbbbbbb-0000-4000-8000-00000000000b', 'conv_hard-b-1', 'completed'),
  ('c1000000-0000-4000-8000-00000000000d', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_hard-a-d', 'completed'),
  ('c1000000-0000-4000-8000-00000000000e', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_hard-a-e', 'completed'),
  ('c1000000-0000-4000-8000-00000000000f', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_hard-a-f', 'completed');
update public.calls set follow_up_status = 'needs_action' where id = 'c1000000-0000-4000-8000-00000000000e';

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

-- ------------------------------------------------------------ one all-or-nothing save for a list of calls
-- d starts at none, e at needs_action (seeded above).
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111',
    array['c1000000-0000-4000-8000-00000000000e','c1000000-0000-4000-8000-00000000000d']::uuid[], array['done','done'], null),
  '[{"id": "c1000000-0000-4000-8000-00000000000d", "from": "none"}, {"id": "c1000000-0000-4000-8000-00000000000e", "from": "needs_action"}]'::jsonb,
  'many: returns exactly the calls it changed, each with the state it was in');
reset role;
select results_eq($$select resource_id, metadata from public.audit_log
                    where resource_id in ('c1000000-0000-4000-8000-00000000000d','c1000000-0000-4000-8000-00000000000e') order by resource_id$$,
  $$values ('c1000000-0000-4000-8000-00000000000d', '{"from": "none", "to": "done"}'::jsonb),
           ('c1000000-0000-4000-8000-00000000000e', '{"from": "needs_action", "to": "done"}'::jsonb)$$,
  'many: one audit row per call, ids and enums only');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111',
    array['c1000000-0000-4000-8000-00000000000d']::uuid[], array['done'], null),
  '[]'::jsonb, 'many: a call already in that state is not changed and not in the result');
select is(public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111',
    array['c1000000-0000-4000-8000-00000000000f','c2000000-0000-4000-8000-00000000000b']::uuid[], array['done','done'], null),
  null::jsonb, 'many: one other-tenant id refuses the whole list');
select is(public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111',
    array['c1000000-0000-4000-8000-00000000000f','c1000000-0000-4000-8000-0000000000ff']::uuid[], array['done','done'], null),
  null::jsonb, 'many: one unknown id refuses the whole list, with the same answer');
select is(public.set_follow_up_status_many('22222222-2222-4222-8222-222222222222',
    array['c2000000-0000-4000-8000-00000000000b']::uuid[], array['done'], null),
  null::jsonb, 'many: a business the caller is not a member of is refused');
select throws_ok($$select public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111', array['c1000000-0000-4000-8000-00000000000f']::uuid[], array['archived'], null)$$,
  '22023', null, 'many: invalid status rejected');
select throws_ok($$select public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111', array['c1000000-0000-4000-8000-00000000000f','c1000000-0000-4000-8000-00000000000f']::uuid[], array['done','done'], null)$$,
  '22023', null, 'many: a repeated id is rejected');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select is(public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111',
    array['c1000000-0000-4000-8000-00000000000f']::uuid[], array['done'], null),
  null::jsonb, 'many: a deactivated member has no role and is refused');
reset role;
select is((select follow_up_status from public.calls where id = 'c1000000-0000-4000-8000-00000000000f'), 'none',
  'many: refused lists changed nothing');
select is((select count(*)::int from public.audit_log where resource_id in ('c1000000-0000-4000-8000-00000000000f','c2000000-0000-4000-8000-00000000000b')), 0,
  'many: refused lists wrote no audit row');

-- Undo: each call goes back to where it was, only while it is still in the state Done left it.
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111',
    array['c1000000-0000-4000-8000-00000000000d','c1000000-0000-4000-8000-00000000000e']::uuid[], array['none','needs_action'], 'done'),
  '[{"id": "c1000000-0000-4000-8000-00000000000d", "from": "done"}, {"id": "c1000000-0000-4000-8000-00000000000e", "from": "done"}]'::jsonb,
  'undo: both calls go back to their own earlier state');
do $$ begin
  perform public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111',
    array['c1000000-0000-4000-8000-00000000000d','c1000000-0000-4000-8000-00000000000e']::uuid[], array['done','done'], null);
end $$;
reset role;
update public.calls set follow_up_status = 'needs_action' where id = 'c1000000-0000-4000-8000-00000000000e'; -- someone else changed it
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111',
    array['c1000000-0000-4000-8000-00000000000d','c1000000-0000-4000-8000-00000000000e']::uuid[], array['none','none'], 'done'),
  '[{"id": "c1000000-0000-4000-8000-00000000000d", "from": "done"}]'::jsonb,
  'undo: a call changed since is left alone and is not in the result');
reset role;
select is((select follow_up_status from public.calls where id = 'c1000000-0000-4000-8000-00000000000e'), 'needs_action',
  'undo: the call someone else changed kept their value');

set local role anon;
select throws_ok($$select public.set_follow_up_status_many('11111111-1111-4111-8111-111111111111', array['c1000000-0000-4000-8000-00000000000f']::uuid[], array['done'], null)$$,
  '42501', null, 'many: anon cannot execute the RPC');
reset role;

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
select is(public.inbox_fail((select id from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_hard-x-1'), 'unmapped_agent', true,
  (select claim_token from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_hard-x-1')),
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
