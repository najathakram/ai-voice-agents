-- S6-F6 (migration 20261213140000): text_sender_set_state_service asks private.is_platform_admin_user(actor).
-- Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(8);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('f0000000-0000-4000-8000-0000000000f1', 'sa-admin@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('f0000000-0000-4000-8000-0000000000f2', 'sa-member@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.platform_admins (user_id) values ('f0000000-0000-4000-8000-0000000000f1');

select is(private.is_platform_admin_user('f0000000-0000-4000-8000-0000000000f1'), true, 'an admin row is a platform admin');
select is(private.is_platform_admin_user('f0000000-0000-4000-8000-0000000000f2'), false, 'a user with no admin row is not');
select is(private.is_platform_admin_user(null), false, 'and neither is no one');

select is(public.text_sender_set_state_service('f0000000-0000-4000-8000-0000000000f2', 'platform', null, 'pending', null, 'MGsa-platform1', null, null) ->> 'error',
  'not_allowed', 'a non-admin actor is refused');
select is((select count(*)::int from public.text_senders where scope = 'platform' and state <> 'not_set_up'), 0,
  'and nothing was written');
select is((select count(*)::int from public.audit_log where action = 'text_sender.state_set'), 0, 'and nothing was audited');

select is(public.text_sender_set_state_service('f0000000-0000-4000-8000-0000000000f1', 'platform', null, 'pending', null, 'MGsa-platform1', null, null) ->> 'state',
  'pending', 'an admin actor changes the state');
select is((select actor_user_id from public.audit_log where action = 'text_sender.state_set'), 'f0000000-0000-4000-8000-0000000000f1'::uuid,
  'and is the audited actor');

select * from finish();
rollback;
