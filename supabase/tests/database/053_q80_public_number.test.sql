-- Q80 (migration 20261218100000): a business's public number is set by platform staff only. No member can claim a number, so
-- no business can take another's first; a member reads only their own business's numbers. Synthetic data only; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(13);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('c0000000-0000-4000-8000-0000000000c1', 'q80-owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('c0000000-0000-4000-8000-0000000000c2', 'q80-owner-b@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status) values
  ('c1111111-1111-4111-8111-1111111111c1', 'q80-alpha', 'Q80 Alpha (synthetic)', 'active'),
  ('c2222222-2222-4222-8222-2222222222c2', 'q80-bravo', 'Q80 Bravo (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('c1111111-1111-4111-8111-1111111111c1', 'c0000000-0000-4000-8000-0000000000c1', 'owner', true),
  ('c2222222-2222-4222-8222-2222222222c2', 'c0000000-0000-4000-8000-0000000000c2', 'owner', true);

-- Staff (service role) set the numbers: Bravo's real number is set by staff, then Alpha's owner tries to take it.
select isnt(public.phone_number_save_service('c2222222-2222-4222-8222-2222222222c2', '+15550190001', 'Synthetic carrier', null, null), null,
  'staff save Bravo''s public number');
select is((select count(*)::int from public.audit_log where action = 'phone_number.saved' and tenant_id = 'c2222222-2222-4222-8222-2222222222c2'), 1,
  'the staff save is audited');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
select throws_ok($$select public.phone_number_save('c1111111-1111-4111-8111-1111111111c1', '+15550190002', 'x', null)$$,
  '42883', null, 'an owner has no function to claim a public number (not even an unclaimed one)');
select throws_ok($$select public.phone_number_save_service('c1111111-1111-4111-8111-1111111111c1', '+15550190002', 'x', null, null)$$,
  '42501', null, 'the staff function is not callable by a member');
select throws_ok($$insert into public.phone_numbers (tenant_id, public_number) values ('c1111111-1111-4111-8111-1111111111c1', '+15550190003')$$,
  '42501', null, 'an owner cannot write the table directly either');
select is((select count(*)::int from public.phone_numbers), 0, 'Alpha''s owner sees no number of Bravo''s (read isolation)');

set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-0000000000c2","role":"authenticated"}';
select is((select count(*)::int from public.phone_numbers where public_number = '+15550190001'), 1, 'Bravo''s owner sees their own number');

reset role;
set local role anon;
select throws_ok($$select public.phone_number_save_service('c1111111-1111-4111-8111-1111111111c1', '+15550190002', 'x', null, null)$$,
  '42501', null, 'anon cannot call the staff function');
reset role;

-- Staff refusals: a number Bravo holds cannot be given to Alpha, a malformed number, one of our forwarding lines.
select throws_ok($$select public.phone_number_save_service('c1111111-1111-4111-8111-1111111111c1', '+15550190001', 'x', null, null)$$,
  '22023', 'number_unavailable', 'staff cannot give Alpha a number Bravo holds');
select throws_ok($$select public.phone_number_save_service('c1111111-1111-4111-8111-1111111111c1', '555', 'x', null, null)$$,
  '22023', 'invalid_number', 'a malformed number is refused');
select is(public.phone_number_set_forwarding_service('c2222222-2222-4222-8222-2222222222c2', '+15550190001', '+15550190009') is not null, true,
  'staff set our line on Bravo''s number');
select throws_ok($$select public.phone_number_save_service('c1111111-1111-4111-8111-1111111111c1', '+15550190009', 'x', null, null)$$,
  '22023', 'number_unavailable', 'our forwarding line is never a public number');
select is((select count(*)::int from public.phone_numbers where tenant_id = 'c1111111-1111-4111-8111-1111111111c1'), 0, 'Alpha holds no number after every refusal');
select * from finish();
rollback;
