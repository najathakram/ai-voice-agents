-- B01 schema tests: call/transcript isolation, inbox lockout, snapshot idempotency and
-- tenant-mismatch guard, dedupe, retry/dead-letter. Synthetic data only. (SRS-09, 16, 17)
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(24);

insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-00000000000a', 'owner-a@synthetic.test', 'authenticated', 'authenticated'),
  ('b0000000-0000-4000-8000-00000000000a', 'owner-b@synthetic.test', 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-111111111111', 'alpha-builders', 'Alpha Builders (synthetic)', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'bravo-roofing', 'Bravo Roofing (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000a', 'owner'),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-00000000000a', 'owner');
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'proj_a', 'agent_a', 'alpha-receptionist', 'active'),
  ('bbbbbbbb-0000-4000-8000-00000000000b', '22222222-2222-4222-8222-222222222222', 'proj_b', 'agent_b', 'bravo-receptionist', 'active');

-- ------------------------------------------------------------ snapshot apply (service path)
select lives_ok($$select public.apply_call_snapshot(
  '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_aaaaaaaa-1',
  '{"caller_e164":"+15550000001","dialed_e164":"+15550000002","started_at":"2026-12-01T15:00:00Z","ended_at":"2026-12-01T15:02:00Z","duration_seconds":120,"status":"completed","summary":"Synthetic roof leak inquiry","recording_state":"pending"}',
  '[{"seq":0,"speaker":"assistant","text":"Hi, this is the virtual receptionist."},{"seq":1,"speaker":"caller","text":"My roof is leaking."}]',
  true, '2026-12-01T15:02:01Z')$$, 'ended snapshot applies');
select is((select count(*)::int from public.transcript_turns where tenant_id = '11111111-1111-4111-8111-111111111111'), 2, 'two turns stored');

select lives_ok($$select public.apply_call_snapshot(
  '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_aaaaaaaa-1',
  '{"caller_e164":"+15550000001","started_at":"2026-12-01T15:00:00Z","ended_at":"2026-12-01T15:02:00Z","duration_seconds":120,"status":"completed","summary":"Synthetic roof leak inquiry","recording_state":"pending"}',
  '[{"seq":0,"speaker":"assistant","text":"Hi, this is the virtual receptionist."},{"seq":1,"speaker":"caller","text":"My roof is leaking."}]',
  true, '2026-12-01T15:02:01Z')$$, 'replayed snapshot is accepted');
select is((select count(*)::int from public.calls where provider_conversation_id = 'conv_aaaaaaaa-1'), 1,
  'replay does not duplicate the call');
select is((select count(*)::int from public.transcript_turns where tenant_id = '11111111-1111-4111-8111-111111111111'), 2, 'replay does not duplicate turns');

select lives_ok($$select public.apply_call_snapshot(
  '11111111-1111-4111-8111-111111111111', null, 'conv_aaaaaaaa-1', '{"status":"in_progress"}', '[]', false,
  '2026-12-01T15:03:00Z')$$, 'late partial (analysis) event accepted');
select is((select status from public.calls where provider_conversation_id = 'conv_aaaaaaaa-1'), 'completed',
  'late partial event does not regress status');
select is((select count(*)::int from public.transcript_turns where tenant_id = '11111111-1111-4111-8111-111111111111'), 2, 'partial event keeps transcript');

select lives_ok($$select public.apply_call_snapshot(
  '11111111-1111-4111-8111-111111111111', null, 'conv_aaaaaaaa-2', '{"status":"in_progress","transferred_to_e164":"+15550000009"}',
  '[]', false, '2026-12-01T16:00:00Z')$$, 'out-of-order transfer before end creates partial call');
select is((select disposition from public.calls where provider_conversation_id = 'conv_aaaaaaaa-2'), 'transferred',
  'transfer sets disposition');

select throws_ok($$select public.apply_call_snapshot(
  '22222222-2222-4222-8222-222222222222', 'bbbbbbbb-0000-4000-8000-00000000000b', 'conv_aaaaaaaa-1', '{"status":"completed"}',
  '[]', true, '2026-12-01T17:00:00Z')$$, 'P0002', 'tenant mismatch for conversation',
  'a conversation can never move to another tenant');
select throws_ok($$select public.apply_call_snapshot(
  '22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_bbbbbbbb-9', '{"status":"completed"}',
  '[]', false, '2026-12-01T17:00:00Z')$$, '23503', null,
  'composite FK rejects tenant B call pointing at tenant A agent');

select public.apply_call_snapshot('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-0000-4000-8000-00000000000b',
  'conv_bbbbbbbb-1', '{"status":"completed","caller_e164":"+15550000077"}',
  '[{"seq":0,"speaker":"caller","text":"Bravo synthetic caller"}]', true, '2026-12-01T18:00:00Z');

-- ------------------------------------------------------------ inbox dedupe and retry
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload)
values ('phonic', 'conversation.ended:conv_x', 'conversation.ended', '{}');
select throws_ok($$insert into public.webhook_inbox (provider, dedupe_key, event_type, payload)
  values ('phonic', 'conversation.ended:conv_x', 'conversation.ended', '{}')$$, '23505', null,
  'duplicate delivery rejected by dedupe key');

update public.webhook_inbox set max_attempts = 2 where dedupe_key = 'conversation.ended:conv_x';
select is((select count(*)::int from public.inbox_claim(10, 30)), 1, 'claim returns the pending event');
select is((select count(*)::int from public.inbox_claim(10, 30)), 0, 'leased event is not claimed twice');
select is(public.inbox_fail((select id from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_x'),
  'synthetic transient', false,
  (select claim_token from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_x')), 'failed'::public.inbox_state, 'first failure schedules retry');
update public.webhook_inbox set next_attempt_at = now() - interval '1 second' where dedupe_key = 'conversation.ended:conv_x';
select is((select count(*)::int from public.inbox_claim(10, 30)), 1, 'due retry is claimed again');
select is(public.inbox_fail((select id from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_x'),
  'synthetic transient', false,
  (select claim_token from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_x')), 'dead'::public.inbox_state, 'exhausted attempts dead-letter');

-- ------------------------------------------------------------ client isolation
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq('select provider_conversation_id from public.calls order by 1',
  array['conv_aaaaaaaa-1', 'conv_aaaaaaaa-2'], 'owner A sees only A calls');
select is((select count(*)::int from public.transcript_turns where tenant_id = '11111111-1111-4111-8111-111111111111'), 2, 'owner A sees only A transcript turns');
select throws_ok('select count(*) from public.webhook_inbox', '42501', null, 'clients cannot read the inbox');
select throws_ok($$update public.calls set summary = 'tampered'$$, '42501', null,
  'clients cannot edit call content');
select throws_ok($$update public.calls set follow_up_status = 'needs_action' where provider_conversation_id = 'conv_bbbbbbbb-1'$$,
  '42501', null, 'clients cannot update calls directly (follow-up goes through the audited RPC)');
reset role;
select is((select follow_up_status from public.calls where provider_conversation_id = 'conv_bbbbbbbb-1'), 'none',
  'tenant B call untouched by tenant A update');

select * from finish();
rollback;
