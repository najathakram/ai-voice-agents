-- S7 B1: inbox lanes, claim fence token, insert-if-absent, repair candidates. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(17);

-- ------------------------------------------------------------ lane column and the two-argument claim
select has_column('public', 'webhook_inbox', 'lane', 'the queue has a lane column');
select has_column('public', 'webhook_inbox', 'claim_token', 'the queue has a claim token column');

insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane) values
  ('phonic', 'recording.copy:conv_lane-job', 'recording.copy', '{}', 'job'),
  ('phonic', 'reconcile.ended:conv_lane-rec', 'conversation.reconciled', '{}', 'reconcile'),
  ('phonic', 'conversation.ended:conv_lane-evt', 'conversation.ended', '{}', 'event');

select is((select count(*)::int from public.inbox_claim(10, 60) where lane = 'job'), 0,
  'a lane job row is never returned by the two-argument claim');
select is((select state::text from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_lane-evt'),
  'processing', 'the two-argument claim took the event lane row');
select is((select state::text from public.webhook_inbox where dedupe_key = 'reconcile.ended:conv_lane-rec'),
  'pending', 'the two-argument claim left the reconcile lane row');
select is((select count(*)::int from public.inbox_claim(10, 60, 'reconcile')), 1, 'the reconcile lane is claimed by name');
select is((select count(*)::int from public.inbox_claim(10, 60, 'job', 'reconcile.recheck')), 0,
  'an event type filter hides job rows of another type');
select is((select count(*)::int from public.inbox_claim(10, 60, 'job', 'recording.copy')), 1, 'the job lane is claimed by name and type');

-- ------------------------------------------------------------ requeue keeps the lane
update public.webhook_inbox set state = 'dead', claim_token = null where dedupe_key = 'recording.copy:conv_lane-job';
select is(public.inbox_enqueue('phonic', 'recording.copy:conv_lane-job', 'd2', 'recording.copy', '{}'::jsonb, 'event'),
  'requeued', 'a dead row is requeued by the webhook form');
select is((select lane from public.webhook_inbox where dedupe_key = 'recording.copy:conv_lane-job'), 'job',
  'requeue on conflict keeps the lane');

-- ------------------------------------------------------------ insert-if-absent never revives a dead row
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, state, attempts)
values ('phonic', 'reconcile.ended:conv_dead', 'conversation.reconciled',
  '{"event_type": "conversation.reconciled", "dedupe_key": "reconcile.ended:conv_dead", "scrubbed": true}', 'reconcile', 'dead', 8);
select is(public.inbox_enqueue_if_absent('phonic', 'reconcile.ended:conv_dead', null, 'conversation.reconciled', '{"x":1}'::jsonb, 'reconcile'), 'exists', 'call 1 reports exists');
select is(public.inbox_enqueue_if_absent('phonic', 'reconcile.ended:conv_dead', null, 'conversation.reconciled', '{"x":2}'::jsonb, 'reconcile'), 'exists', 'call 2 reports exists');
select is(public.inbox_enqueue_if_absent('phonic', 'reconcile.ended:conv_dead', null, 'conversation.reconciled', '{"x":3}'::jsonb, 'reconcile'), 'exists', 'call 3 reports exists');
select results_eq($$select state::text, attempts, payload ? 'scrubbed' from public.webhook_inbox where dedupe_key = 'reconcile.ended:conv_dead'$$,
  $$values ('dead', 8, true)$$, 'inbox_enqueue_if_absent never revives a dead row: state, attempts and scrubbed payload unchanged');

-- ------------------------------------------------------------ the fence token
insert into public.webhook_inbox (provider, dedupe_key, event_type, payload, lane, max_attempts)
values ('phonic', 'conversation.ended:conv_fence', 'conversation.ended', '{}', 'event', 5);
select is((select count(*)::int from public.inbox_claim(10, 60) where dedupe_key = 'conversation.ended:conv_fence'), 1, 'first claim');
create temp table fence_first as
  select claim_token as token from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_fence';
-- The lease runs out and a second worker claims the row: it gets a new token.
update public.webhook_inbox set locked_until = now() - interval '1 second' where dedupe_key = 'conversation.ended:conv_fence';
select is((select count(*)::int from public.inbox_claim(10, 60) where dedupe_key = 'conversation.ended:conv_fence'), 1, 'second claim after the lease ran out');
select ok(
  not public.inbox_complete((select id from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_fence'),
    null::uuid, (select token from fence_first))
  and public.inbox_fail((select id from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_fence'),
    'stale', false, (select token from fence_first)) is null
  and (select state::text from public.webhook_inbox where dedupe_key = 'conversation.ended:conv_fence') = 'processing',
  'a stale claim token cannot complete or fail a row: 0 rows changed, state processing');

select * from finish();
rollback;
