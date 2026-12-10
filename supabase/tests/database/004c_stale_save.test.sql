-- No silent overwrite (A9). Customer details, job details and a next step carry the version the form loaded;
-- the database refuses a save made against an older version and changes nothing. Done carries the step the person saw (F1). Two members, one business.
-- Synthetic data only (555-01xx numbers).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(35);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-00000000000c', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-00000000000d', 'staff-a2@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-111111111111', 'alpha-builders', 'Alpha Builders (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000c', 'staff', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000d', 'staff', true);

create temp table ids (k text primary key, v uuid);
grant all on ids to public;
create function pg_temp.audit_count() returns bigint language sql security definer set search_path = '' as $f$
  select count(*) from public.audit_log where tenant_id = '11111111-1111-4111-8111-111111111111' and actor_kind = 'user';
$f$;
grant execute on function pg_temp.audit_count() to public;
create temp table seen (k text primary key, n bigint);
grant all on seen to public;

set local role authenticated;
-- Session one (Sam) makes a customer and a job.
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
insert into ids select 'c', public.contact_save('11111111-1111-4111-8111-111111111111', null, 'Stale Test', '+15550130001', null, null);
insert into ids select 'l', public.lead_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c'), 'Original work');

-- Both sessions load the forms at version 1.
select is((select version from public.contacts where id = (select v from ids where k = 'c')), 1, 'a new customer is at version 1');
select is((select version from public.leads where id = (select v from ids where k = 'l')), 1, 'a new job is at version 1');

-- ------------------------------------------------------------ customer details
select is(public.contact_save('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c'), 'Stale Test', '+15550130001', null, '1 First Street', 1), (select v from ids where k = 'c'),
  'session one saves details against the version it loaded');
select is((select version from public.contacts where id = (select v from ids where k = 'c')), 2, 'a saved change moves the version on');
insert into seen select 'c', pg_temp.audit_count();
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok($$select public.contact_save('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c'), 'Stale Test', '+15550130001', null, '2 Second Street', 1)$$,
  '55006', 'stale_version', 'session two saves against version 1 after session one changed it: refused');
select is((select address from public.contacts where id = (select v from ids where k = 'c')), '1 First Street', 'the refused save changed nothing');
select is((select version from public.contacts where id = (select v from ids where k = 'c')), 2, 'the refused save did not move the version');
select is(pg_temp.audit_count(), (select n from seen where k = 'c'), 'the refused save wrote no audit row');
select is(public.contact_save('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c'), 'Stale Test', '+15550130001', null, '2 Second Street', 2), (select v from ids where k = 'c'),
  'after reading the current version, session two can save on purpose');
select is(public.contact_save('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c'), 'Stale Test', '+15550130001', null, '3 Third Street'), (select v from ids where k = 'c'),
  'an Undo sends no version and is last change wins');

-- ------------------------------------------------------------ job details
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.lead_save_details('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Session one work', null, null, null, 1), 2, 'session one saves job details at version 1 and is told the new version');
insert into seen select 'l', pg_temp.audit_count();
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok($$select public.lead_save_details('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Session two work', null, null, null, 1)$$,
  '55006', 'stale_version', 'session two saves job details against version 1: refused');
select is((select scope from public.leads where id = (select v from ids where k = 'l')), 'Session one work', 'the refused job details changed nothing');
select is(pg_temp.audit_count(), (select n from seen where k = 'l'), 'the refused job details wrote no audit row');
select is(public.lead_save_details('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Session two work', null, null, null, 2), 3, 'with the current version it saves and is told the new version');

-- ------------------------------------------------------------ next step
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is((select version from public.leads where id = (select v from ids where k = 'l')), 3, 'job version is 3 now');
select is(public.lead_set_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Call Sam', '2026-12-20', 3), 4, 'session one sets the next step at version 3 and is told the new version');
insert into seen select 'n', pg_temp.audit_count();
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok($$select public.lead_set_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Call Dee', '2026-12-21', 3)$$,
  '55006', 'stale_version', 'session two sets the next step against version 3: refused');
select is((select next_step from public.leads where id = (select v from ids where k = 'l')), 'Call Sam', 'the refused next step changed nothing');
select is(pg_temp.audit_count(), (select n from seen where k = 'n'), 'the refused next step wrote no audit row');
select is(public.lead_set_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Call Dee', '2026-12-21', 4), 5, 'with the current version it saves and is told the new version');
select is(public.lead_set_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Call Dee again', '2026-12-22'), 6, 'an Undo sends no version and is last change wins');

-- ------------------------------------------------------------ what moves the version
reset role;
select is((select version from public.leads where id = (select v from ids where k = 'l')), 6, 'every saved change moved the job version on exactly once');
update public.contacts set last_activity_at = now() where id = (select v from ids where k = 'c');
select is((select version from public.contacts where id = (select v from ids where k = 'c')), 4, 'new activity on a customer (a call, a note) does not move its version');

-- ------------------------------------------------------------ the versioned customer save (C1)
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is((public.contact_save_versioned('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c'), 'Stale Test', '+15550130001', null, '4 Fourth Street', 4)->>'version')::int, 5, 'the versioned customer save tells the new version');
select is((public.contact_save_versioned('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c'), 'Stale Test', '+15550130001', null, '4 Fourth Street', 5)->>'version')::int, 5, 'saving the same values again is a no-op and tells the same version');

-- ------------------------------------------------------------ Done clears only the step the person saw (F1)
-- The job holds "Call Dee again", due 2026-12-22. Sam's screen still shows the step he saw earlier.
select is((select next_step from public.leads where id = (select v from ids where k = 'l')), 'Call Dee again', 'the job holds the step Dee saved');
insert into seen select 'd', pg_temp.audit_count();
select throws_ok($$select public.lead_complete_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Call Dee', '2026-12-21')$$,
  '55006', 'stale_version', 'Done on a step that is no longer the one saved: refused');
select throws_ok($$select public.lead_complete_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Call Dee again', '2026-12-21')$$,
  '55006', 'stale_version', 'Done on the right text with another due date: refused');
select is((select next_step from public.leads where id = (select v from ids where k = 'l')), 'Call Dee again', 'the refused Done left the step in place');
select is(pg_temp.audit_count(), (select n from seen where k = 'd'), 'the refused Done wrote no audit row');
select is(public.lead_complete_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Call Dee again', '2026-12-22') - 'version',
  '{"text": "Call Dee again", "due": "2026-12-22"}'::jsonb, 'Done on the step it shows works and returns it');
select is((select next_step from public.leads where id = (select v from ids where k = 'l')), null, 'the step is cleared');
select isnt(public.lead_set_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l'), 'Call Dee again', '2026-12-22'), null, 'the Undo of Done sets it again, no version needed');
select is((select next_step from public.leads where id = (select v from ids where k = 'l')), 'Call Dee again', 'the Undo brought the step back');

select * from finish();
rollback;
