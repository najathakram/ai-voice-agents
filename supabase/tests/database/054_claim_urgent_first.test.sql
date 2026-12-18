-- Claim order (migration 20261218150000): an urgent text is claimed before an older email. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(1);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a5000000-0000-4000-8000-0000000000a1', 'owner-a@urgent-first.synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a5000000-0000-4000-8000-0000000000a2', 'owner-b@urgent-first.synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('a6000000-0000-4000-8000-0000000000a1', 'urgentfirst-a', 'Urgent First Alpha (synthetic)', 'active', 'America/New_York'),
  ('a6000000-0000-4000-8000-0000000000b2', 'urgentfirst-b', 'Urgent First Bravo (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('a6000000-0000-4000-8000-0000000000a1', 'a5000000-0000-4000-8000-0000000000a1', 'owner', true),
  ('a6000000-0000-4000-8000-0000000000b2', 'a5000000-0000-4000-8000-0000000000a2', 'owner', true);

-- A: an ordinary email alert, made older. B: an urgent call with a verified phone and email off, so only a text is queued.
select public.notify_service('a6000000-0000-4000-8000-0000000000a1', 'usage_100', 'system', null, 'urgentfirst-1');
update public.notification_deliveries set next_attempt_at = now() - interval '1 hour'
  where tenant_id = 'a6000000-0000-4000-8000-0000000000a1' and channel = 'email';
insert into public.member_text_phones (tenant_id, user_id, phone_e164, state, verified_at) values
  ('a6000000-0000-4000-8000-0000000000b2', 'a5000000-0000-4000-8000-0000000000a2', '+15550170041', 'verified', now());
insert into public.notification_prefs (tenant_id, user_id, kind, email) values
  ('a6000000-0000-4000-8000-0000000000b2', 'a5000000-0000-4000-8000-0000000000a2', 'urgent_call', false);
select public.notify_urgent_call_service('a6000000-0000-4000-8000-0000000000b2', 'conv-urgentfirst', null, 'gas_smell', null);

select results_eq(
  $$select channel from public.notification_deliveries_claim_service(1, array['email', 'sms'])$$,
  $$values ('sms'::text)$$,
  'with an older email and a newer urgent text waiting, a claim of 1 returns the text');

select * from finish();
rollback;
