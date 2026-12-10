-- Customers (migration 0400): RLS, audited RPCs, phone_in_use, merge/unmerge round trip,
-- link_call_contact. Synthetic data only (555-01xx numbers).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(138);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-00000000000a', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-00000000000c', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{"full_name": "Sam Staff"}'),
  ('a0000000-0000-4000-8000-00000000000d', 'staff-a2@synthetic.test', 'authenticated', 'authenticated', '{"name": "Dee Second"}'),
  ('a0000000-0000-4000-8000-00000000000e', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-00000000000f', 'gone-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-00000000000a', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('c0000000-0000-4000-8000-00000000000a', 'owner-c@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status) values
  ('11111111-1111-4111-8111-111111111111', 'alpha-builders', 'Alpha Builders (synthetic)', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'bravo-roofing', 'Bravo Roofing (synthetic)', 'active'),
  ('33333333-3333-4333-8333-333333333333', 'charlie-suspended', 'Charlie Suspended (synthetic)', 'suspended');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000a', 'owner', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000c', 'staff', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000d', 'staff', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000e', 'manager', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-00000000000f', 'staff', false),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-00000000000a', 'owner', true),
  ('33333333-3333-4333-8333-333333333333', 'c0000000-0000-4000-8000-00000000000a', 'owner', true);
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('aaaaaaaa-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'proj_a', 'agent_a', 'alpha-receptionist', 'active');
insert into public.calls (id, tenant_id, agent_id, provider_conversation_id, status, disposition, caller_e164) values
  ('c1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_cust-1', 'completed', 'callback_requested', '+15550110001'),
  ('c1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-00000000000a', 'conv_cust-2', 'completed', 'info_only', '+15550110002');
insert into public.calls (id, tenant_id, provider_conversation_id, status, caller_withheld) values
  ('c1000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'conv_cust-3', 'completed', true);

-- ------------------------------------------------------------ structure
select is((select count(*)::int from pg_class where relname in ('contacts', 'leads', 'contact_events') and relnamespace = 'public'::regnamespace and relrowsecurity), 3,
  'RLS is on for contacts, leads and contact_events');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name in ('contacts', 'leads', 'contact_events')
             and grantee = 'authenticated' and privilege_type <> 'SELECT'), 0,
  'authenticated has SELECT only on the three tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and table_name in ('contacts', 'leads', 'contact_events', 'customer_list') and grantee = 'anon'), 0,
  'anon has nothing on the customer tables or view');
set local role authenticated;
select throws_ok($$truncate public.contacts$$, '42501', null, 'authenticated cannot TRUNCATE contacts');
reset role;

-- Audit state of tenant A user writes: "<count>|<newest action>|<newest target>". Asserted after every
-- call, so a doubled row, a missing row or a row written by a refusal is caught where it happens.
create function pg_temp.audit_state() returns text language sql security definer set search_path = '' as $f$
  select (select count(*) from public.audit_log where tenant_id = '11111111-1111-4111-8111-111111111111' and actor_kind = 'user')::text
    || '|' || coalesce((select a.action || '|' || coalesce(a.resource_id, '') from public.audit_log a
                        where a.tenant_id = '11111111-1111-4111-8111-111111111111' and a.actor_kind = 'user'
                        order by a.id desc limit 1), 'none');
$f$;
grant execute on function pg_temp.audit_state() to public;

-- ------------------------------------------------------------ owner A creates data
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;
insert into ids select 'c1', public.contact_save('11111111-1111-4111-8111-111111111111', null, '  Pat Rivera ', '+15550120001', 'pat@synthetic.test', null);
insert into ids select 'c2', public.contact_save('11111111-1111-4111-8111-111111111111', null, null, '+15550120002', null, '12 Synthetic Way');
select isnt((select v from ids where k = 'c1'), null, 'contact created');
select is(pg_temp.audit_state(), '2|contact.created|' || (select v::text from ids where k = 'c2'), 'audit: two creates left two rows, newest is the second contact');
select is((select name from public.contacts where id = (select v from ids where k = 'c1')), 'Pat Rivera', 'text is trimmed');

select throws_ok($$select public.contact_save('11111111-1111-4111-8111-111111111111', null, 'Dup', '+15550120001', null, null)$$,
  '23505', 'phone_in_use', 'creating with a phone in use raises phone_in_use');
select throws_ok($$select public.contact_save('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c2'), null, '+15550120001', null, null)$$,
  '23505', 'phone_in_use', 'updating to a phone in use raises phone_in_use');
select throws_ok($$select public.contact_save('11111111-1111-4111-8111-111111111111', null, 'X', '5550120009', null, null)$$,
  '22023', null, 'a phone that is not E.164 is invalid input');
select throws_ok($$select public.contact_save('11111111-1111-4111-8111-111111111111', null, 'X', null, 'not-an-email', null)$$,
  '22023', null, 'bad email is invalid input');
select is(pg_temp.audit_state(), '2|contact.created|' || (select v::text from ids where k = 'c2'), 'audit: the five refused saves wrote nothing');

-- update with one changed field: event lists only the field name
select is(public.contact_save('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'), 'Pat Rivera', '+15550120001', 'pat@synthetic.test', '5 Test Road'),
  (select v from ids where k = 'c1'), 'update returns the id');
select is(pg_temp.audit_state(), '3|contact.updated|' || (select v::text from ids where k = 'c1'), 'audit: the update left one contact.updated row');
reset role;
select results_eq($$select meta from public.contact_events where contact_id = (select v from ids where k = 'c1') and kind = 'details_changed' and not (meta ? 'created')$$,
  $$values ('{"fields": ["address"]}'::jsonb)$$, 'details_changed meta holds field names only');
select is((select count(*)::int from public.audit_log where resource_id = (select v::text from ids where k = 'c1') and action = 'contact.updated'), 1,
  'exactly one audit row for the update');

-- jobs
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into ids select 'l1', public.lead_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'), 'Replace the roof SYNTH-SCOPE');
select is((select stage from public.leads where id = (select v from ids where k = 'l1')), 'new', 'new job starts at stage new');
select is(pg_temp.audit_state(), '4|lead.created|' || (select v::text from ids where k = 'l1'), 'audit: lead.created on the job');
select is(public.lead_set_stage('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'won'), true, 'stage set');
select is(pg_temp.audit_state(), '5|lead.stage_set|' || (select v::text from ids where k = 'l1'), 'audit: lead.stage_set after won');
select isnt((select closed_at from public.leads where id = (select v from ids where k = 'l1')), null, 'won sets closed_at');
select is(public.lead_set_stage('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'contacted'), true, 'reopened');
select is(pg_temp.audit_state(), '6|lead.stage_set|' || (select v::text from ids where k = 'l1'), 'audit: lead.stage_set after reopen');
select is((select closed_at from public.leads where id = (select v from ids where k = 'l1')), null, 'leaving won clears closed_at');
select throws_ok($$select public.lead_set_stage('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'archived')$$,
  '22023', null, 'invalid stage rejected');
select is(pg_temp.audit_state(), '6|lead.stage_set|' || (select v::text from ids where k = 'l1'), 'audit: the invalid stage wrote nothing');
select isnt(public.lead_set_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'Call back SYNTH-STEP', '2026-12-12'), null, 'next step set');
select is(pg_temp.audit_state(), '7|lead.next_step_set|' || (select v::text from ids where k = 'l1'), 'audit: lead.next_step_set');
select is(public.lead_complete_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'Call back SYNTH-STEP', '2026-12-12') - 'version',
  '{"text": "Call back SYNTH-STEP", "due": "2026-12-12"}'::jsonb, 'complete returns the text and due date (and the version, C1)');
select is(pg_temp.audit_state(), '8|lead.next_step_done|' || (select v::text from ids where k = 'l1'), 'audit: lead.next_step_done');
select is(public.lead_complete_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'Call back SYNTH-STEP', '2026-12-12'), null, 'completing again returns null');
select is(pg_temp.audit_state(), '8|lead.next_step_done|' || (select v::text from ids where k = 'l1'), 'audit: completing again wrote nothing');
select throws_ok($$select public.lead_assign('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'b0000000-0000-4000-8000-00000000000a')$$,
  '22023', null, 'assigning to a user outside the tenant is invalid');
select is(pg_temp.audit_state(), '8|lead.next_step_done|' || (select v::text from ids where k = 'l1'), 'audit: the refused assignment wrote nothing');
select is(public.lead_assign('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'a0000000-0000-4000-8000-00000000000c'), true, 'assigned to a member');
select is(pg_temp.audit_state(), '9|lead.assigned|' || (select v::text from ids where k = 'l1'), 'audit: lead.assigned');

select isnt(public.lead_save_details('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'Replace the roof SYNTH-SCOPE', '9 Elm St', null, 'SYNTH-BUDGET about 20k'), null, 'details saved');
select is(pg_temp.audit_state(), '10|lead.details_saved|' || (select v::text from ids where k = 'l1'), 'audit: lead.details_saved');
select isnt(public.lead_save_details('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'Replace the roof SYNTH-SCOPE', '9 Elm St', null, 'SYNTH-BUDGET about 20k'), null, 'saving the same details again is a no-op');
select is(pg_temp.audit_state(), '10|lead.details_saved|' || (select v::text from ids where k = 'l1'), 'audit: the repeated save wrote nothing');

-- notes: staff author, other staff cannot touch, owner can
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
insert into ids select 'n1', public.contact_note_add('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'), null, 'Gate code SYNTH-NOTE-9999');
select is(pg_temp.audit_state(), '11|contact.note_added|' || (select v::text from ids where k = 'n1'), 'audit: contact.note_added');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select is(public.contact_note_edit('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1'), 'hijack'), false, 'another staff member cannot edit the note');
select is(public.contact_note_delete('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1')), false, 'another staff member cannot delete the note');
select is(pg_temp.audit_state(), '11|contact.note_added|' || (select v::text from ids where k = 'n1'), 'audit: the refused edit and delete wrote nothing');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.contact_note_edit('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1'), 'Gate code changed SYNTH-NOTE-8888'), true, 'author edits own note');
select is(pg_temp.audit_state(), '12|contact.note_edited|' || (select v::text from ids where k = 'n1'), 'audit: contact.note_edited');
select is(public.contact_note_delete('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1')), true, 'author deletes own note');
select is(pg_temp.audit_state(), '13|contact.note_deleted|' || (select v::text from ids where k = 'n1'), 'audit: contact.note_deleted');
select is(public.contact_note_edit('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1'), 'x'), false, 'a deleted note cannot be edited');
select is(pg_temp.audit_state(), '13|contact.note_deleted|' || (select v::text from ids where k = 'n1'), 'audit: editing a deleted note wrote nothing');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.contact_note_restore('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1')), true, 'owner restores it');
select is(pg_temp.audit_state(), '14|contact.note_restored|' || (select v::text from ids where k = 'n1'), 'audit: contact.note_restored');

-- F8: a manager can edit and delete a staff member's note; a job of another contact is refused for a note
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
select is(public.contact_note_edit('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1'), 'Manager edit SYNTH-NOTE-7777'), true, 'a manager edits a staff member note');
select is(public.contact_note_delete('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1')), true, 'a manager deletes a staff member note');
select is(pg_temp.audit_state(), '16|contact.note_deleted|' || (select v::text from ids where k = 'n1'), 'audit: the manager edit and delete left one row each');
select is(public.contact_note_restore('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'n1')), true, 'a manager restores it');
select is(pg_temp.audit_state(), '17|contact.note_restored|' || (select v::text from ids where k = 'n1'), 'audit: contact.note_restored by the manager');
select is(public.contact_note_add('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c2'), (select v from ids where k = 'l1'), 'Wrong job SYNTH-NOTE-6666'), null,
  'a note cannot name a job that belongs to another contact');
select is(pg_temp.audit_state(), '17|contact.note_restored|' || (select v::text from ids where k = 'n1'), 'audit: the refused note wrote nothing');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';

-- staff cannot merge
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.contact_merge('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c2'), (select v from ids where k = 'c1')), false, 'staff cannot merge');
select is(public.contact_unmerge('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c2')), false, 'staff cannot unmerge');

-- ------------------------------------------------------------ other tenant sees and changes nothing
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.contacts) + (select count(*)::int from public.leads) + (select count(*)::int from public.contact_events)
          + (select count(*)::int from public.customer_list), 0, 'tenant B member sees no tenant A customer rows');
select is(public.lead_set_stage('22222222-2222-4222-8222-222222222222', (select v from ids where k = 'l1'), 'lost'), false, 'tenant B cannot change a tenant A job (own tenant id)');
select is(public.lead_set_stage('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'l1'), 'lost'), false, 'tenant B cannot change a tenant A job (their tenant id)');
select is(public.contact_save('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'), 'Hacked', null, null, null), null, 'tenant B cannot edit a tenant A contact');
select is(public.contact_merge('22222222-2222-4222-8222-222222222222', (select v from ids where k = 'c2'), (select v from ids where k = 'c1')), false, 'tenant B cannot merge tenant A contacts');
reset role;
select is((select stage from public.leads where id = (select v from ids where k = 'l1')), 'contacted', 'tenant A job untouched');

-- ------------------------------------------------------------ audit: one row per write, no free text
select is(pg_temp.audit_state(), '17|contact.note_restored|' || (select v::text from ids where k = 'n1'), 'audit: tenant B refusals wrote no tenant A row');
select is((select count(*)::int from public.audit_log
           where metadata::text ~ 'SYNTH|Pat Rivera|5550120|Synthetic Way|Test Road|Elm St'), 0,
  'no audit row contains note text, names, numbers or addresses');
select is((select count(*)::int from public.contact_events
           where kind <> 'note' and (meta::text ~ 'SYNTH|Pat Rivera|5550120|Synthetic Way|Test Road|Elm St')), 0,
  'no system event meta contains free text');

-- ------------------------------------------------------------ merge then unmerge returns every row
update public.calls set contact_id = (select v from ids where k = 'c1') where id = 'c1000000-0000-4000-8000-000000000001';
update public.calls set contact_id = (select v from ids where k = 'c2') where id = 'c1000000-0000-4000-8000-000000000002';
insert into public.leads (tenant_id, contact_id, stage) values ('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c2'), 'quoted');
create temp table snap as
  select 'calls' as t, id, contact_id from public.calls where tenant_id = '11111111-1111-4111-8111-111111111111' and contact_id is not null
  union all select 'leads', id, contact_id from public.leads where tenant_id = '11111111-1111-4111-8111-111111111111'
  union all select 'events', id, contact_id from public.contact_events where tenant_id = '11111111-1111-4111-8111-111111111111';
create temp table c2_before as select name, email, address, phone_e164 from public.contacts where id = (select v from ids where k = 'c2');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.contact_merge('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'), (select v from ids where k = 'c1'))$$,
  '22023', null, 'merging a contact into itself is refused');
select is(public.contact_merge('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'), (select v from ids where k = 'c2')), true, 'owner merges c1 into c2');
select throws_ok($$select public.contact_merge('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'), (select v from ids where k = 'c2'))$$,
  '22023', null, 'merging an already merged contact is refused');
select is((select name from public.contacts where id = (select v from ids where k = 'c2')), 'Pat Rivera', 'empty name of the target was filled');
select is((select count(*)::int from public.customer_list where id = (select v from ids where k = 'c1')), 0, 'merged contact is not listed');
select is((select contact_id from public.calls where id = 'c1000000-0000-4000-8000-000000000001'), (select v from ids where k = 'c2'), 'its call moved to the target');
select is(public.contact_unmerge('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1')), true, 'unmerge');
reset role;
select is((select count(*)::int from (
  select t, id, contact_id from snap
  except
  (select 'calls', id, contact_id from public.calls where tenant_id = '11111111-1111-4111-8111-111111111111' and contact_id is not null
   union all select 'leads', id, contact_id from public.leads where tenant_id = '11111111-1111-4111-8111-111111111111'
   union all select 'events', id, contact_id from public.contact_events where tenant_id = '11111111-1111-4111-8111-111111111111')) x), 0,
  'after unmerge every call, job and event is back where it was');
select results_eq($$select name, email, address, phone_e164 from public.contacts where id = (select v from ids where k = 'c2')$$,
  $$select name, email, address, phone_e164 from c2_before$$, 'the target contact fields are back as they were');
select is((select merged_into_id from public.contacts where id = (select v from ids where k = 'c1')), null, 'c1 is live again');

-- unmerge refuses when the number was taken meanwhile
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.contact_merge('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'), (select v from ids where k = 'c2')), true, 'merge again');
select throws_ok($$select public.contact_save('11111111-1111-4111-8111-111111111111', null, 'Taker', '+15550120001', null, null)$$,
  '23505', 'phone_in_use', 'C3: a number a merge moved onto another customer cannot be given to a new customer');
reset role;
-- Taken meanwhile by a path that does not go through contact_save: unmerge still refuses.
insert into public.contacts (tenant_id, name, phone_e164) values ('11111111-1111-4111-8111-111111111111', 'Taker', '+15550120001');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.contact_unmerge('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'c1'))$$,
  '23505', 'phone_in_use', 'unmerge refuses while the number is used by another live contact');
reset role;

-- ------------------------------------------------------------ F1: unmerge is the reverse of merge, in order
insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('d1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Chain A', '+15550130001'),
  ('d1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Chain B', '+15550130002'),
  ('d1000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'Chain C', '+15550130003');
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, caller_e164, contact_id) values
  ('c1000000-0000-4000-8000-000000000011', '11111111-1111-4111-8111-111111111111', 'conv_chain-a', 'completed', 'info_only', '+15550130001', 'd1000000-0000-4000-8000-000000000001'),
  ('c1000000-0000-4000-8000-000000000012', '11111111-1111-4111-8111-111111111111', 'conv_chain-b', 'completed', 'info_only', '+15550130002', 'd1000000-0000-4000-8000-000000000002'),
  ('c1000000-0000-4000-8000-000000000013', '11111111-1111-4111-8111-111111111111', 'conv_chain-c', 'completed', 'info_only', '+15550130003', 'd1000000-0000-4000-8000-000000000003');
insert into public.leads (id, tenant_id, contact_id, stage) values
  ('e1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000001', 'new'),
  ('e1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000002', 'new'),
  ('e1000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'new');
insert into public.contact_events (id, tenant_id, contact_id, kind, body) values
  ('f1000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000001', 'note', 'chain a'),
  ('f1000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000002', 'note', 'chain b'),
  ('f1000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'note', 'chain c');
create temp table snap_chain as
  select 'calls' as t, id, contact_id from public.calls where contact_id in ('d1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000003')
  union all select 'leads', id, contact_id from public.leads where contact_id in ('d1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000003')
  union all select 'events', id, contact_id from public.contact_events where contact_id in ('d1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000003');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.contact_merge('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000002'), true, 'chain: A merged into B');
select is(public.contact_merge('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000003'), true, 'chain: B merged into C');
select throws_ok($$select public.contact_unmerge('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000001')$$,
  '55000', 'merge_order', 'chain: A cannot be unmerged while B is merged again');
select is((select merged_into_id from public.contacts where id = 'd1000000-0000-4000-8000-000000000001'), 'd1000000-0000-4000-8000-000000000002'::uuid,
  'chain: the refused unmerge changed nothing');
select is(public.contact_unmerge('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000002'), true, 'chain: B unmerged first');
select is(public.contact_unmerge('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000001'), true, 'chain: then A unmerged');
reset role;
select is((select count(*)::int from (
  select t, id, contact_id from snap_chain
  except
  (select 'calls', id, contact_id from public.calls union all select 'leads', id, contact_id from public.leads
   union all select 'events', id, contact_id from public.contact_events)) x), 0,
  'chain: every call, job and event of A, B and C is back on its own customer');

-- ------------------------------------------------------------ F3 (after a merge) and F2 (history follows the job)
insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('d1000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'Later X', '+15550130004'),
  ('d1000000-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'Later Y', '+15550130005');
insert into public.leads (id, tenant_id, contact_id, stage) values
  ('e1000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000004', 'quoted');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.contact_merge('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000005'), true, 'later: X merged into Y');
select is(public.lead_set_stage('11111111-1111-4111-8111-111111111111', 'e1000000-0000-4000-8000-000000000004', 'contacted'), true, 'later: the old job of X moves to contacted');
insert into ids select 'jn', public.contact_note_add('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000004', 'Note on the old job SYNTH-JOB');
insert into ids select 'yn', public.contact_note_add('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000005', null, 'Note on Y itself SYNTH-Y');
reset role;
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, caller_e164) values
  ('c1000000-0000-4000-8000-000000000014', '11111111-1111-4111-8111-111111111111', 'conv_later-x', 'completed', 'info_only', '+15550130004');
create temp table n_contacts as select count(*)::int as n from public.contacts where tenant_id = '11111111-1111-4111-8111-111111111111';
set local role service_role;
select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000014');
reset role;
select is((select contact_id from public.calls where id = 'c1000000-0000-4000-8000-000000000014'), 'd1000000-0000-4000-8000-000000000005'::uuid,
  'link: a call from a merged number lands on the live customer');
select is((select count(*)::int from public.contacts where tenant_id = '11111111-1111-4111-8111-111111111111'), (select n from n_contacts), 'link: and no new contact is made');
update public.contacts set merged_at = merged_at - interval '1 hour' where id = 'd1000000-0000-4000-8000-000000000004';
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.contact_unmerge('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000004'), true, 'later: X unmerged');
reset role;
select is((select contact_id from public.leads where id = 'e1000000-0000-4000-8000-000000000004'), 'd1000000-0000-4000-8000-000000000004'::uuid, 'later: the job is back on X');
select is((select contact_id from public.contact_events where lead_id = 'e1000000-0000-4000-8000-000000000004' and kind = 'stage_changed'),
  'd1000000-0000-4000-8000-000000000004'::uuid, 'later: its stage_changed event followed the job');
select is((select contact_id from public.contact_events where id = (select v from ids where k = 'jn')),
  'd1000000-0000-4000-8000-000000000004'::uuid, 'later: the note written on the old job followed the job');
select is((select contact_id from public.contact_events where id = (select v from ids where k = 'yn')),
  'd1000000-0000-4000-8000-000000000005'::uuid, 'later: a note written on Y itself stayed on Y');
select is((select contact_id from public.calls where id = 'c1000000-0000-4000-8000-000000000014'), 'd1000000-0000-4000-8000-000000000004'::uuid,
  'later: the call from X own number after the merge went back to X');
select is((select contact_id from public.contact_events where kind = 'call_linked' and meta ->> 'call_id' = 'c1000000-0000-4000-8000-000000000014'),
  'd1000000-0000-4000-8000-000000000004'::uuid, 'later: and so did its call_linked event');

-- ------------------------------------------------------------ link_call_contact
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'authenticated cannot call link_call_contact');
reset role;
set local role anon;
select throws_ok($$select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000001')$$,
  '42501', null, 'anon cannot call link_call_contact');
reset role;

update public.calls set contact_id = null where id in ('c1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000002');
set local role service_role;
create temp table linked as
  select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000001') as c1,
         public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000002') as c2,
         public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000003') as c3;
grant all on linked to public;
reset role;
select isnt((select c1 from linked), null, 'a call with a number gets a contact');
select is((select c3 from linked), null, 'a withheld caller gets no contact');
select is((select count(*)::int from public.leads where source_call_id = 'c1000000-0000-4000-8000-000000000001'), 1, 'a callback call opened a job');
select is((select count(*)::int from public.leads where source_call_id = 'c1000000-0000-4000-8000-000000000002'), 0, 'an info-only call opened no job');
create temp table counts_1 as
  select (select count(*) from public.contacts) as c, (select count(*) from public.leads) as l,
         (select count(*) from public.contact_events) as e, (select count(*) from public.audit_log) as a;
set local role service_role;
select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000001');
select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000002');
select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000003');
reset role;
select results_eq($$select (select count(*) from public.contacts), (select count(*) from public.leads),
                          (select count(*) from public.contact_events), (select count(*) from public.audit_log)$$,
  $$select c, l, e, a from counts_1$$, 'running link_call_contact again changes nothing');
select is((select actor_kind from public.audit_log where action = 'call.contact_linked' and metadata ->> 'call_id' = 'c1000000-0000-4000-8000-000000000001'), 'service',
  'the link is audited with actor kind service');

-- ------------------------------------------------------------ F7: an old call never opens a job later
insert into public.contacts (id, tenant_id, phone_e164) values ('d1000000-0000-4000-8000-000000000006', '11111111-1111-4111-8111-111111111111', '+15550130006');
insert into public.leads (id, tenant_id, contact_id, stage, created_at) values
  ('e1000000-0000-4000-8000-000000000006', '11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000006', 'new', '2020-01-01 08:00:00+00');
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, caller_e164, started_at) values
  ('c1000000-0000-4000-8000-000000000015', '11111111-1111-4111-8111-111111111111', 'conv_f7-old', 'completed', 'callback_requested', '+15550130006', '2020-01-01 10:00:00+00'),
  ('c1000000-0000-4000-8000-000000000016', '11111111-1111-4111-8111-111111111111', 'conv_f7-new', 'completed', 'callback_requested', '+15550130006', '2030-01-01 10:00:00+00');
set local role service_role;
select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000015');
reset role;
select is((select count(*)::int from public.leads where contact_id = 'd1000000-0000-4000-8000-000000000006'), 1, 'F7: a call that came in while a job was open made no job');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(public.lead_set_stage('11111111-1111-4111-8111-111111111111', 'e1000000-0000-4000-8000-000000000006', 'won'), true, 'F7: the job is closed as won');
reset role;
set local role service_role;
select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000015');
reset role;
select is((select count(*)::int from public.leads where contact_id = 'd1000000-0000-4000-8000-000000000006'), 1, 'F7: linking the old call again still makes no job');
set local role service_role;
select public.link_call_contact('11111111-1111-4111-8111-111111111111', 'c1000000-0000-4000-8000-000000000016');
reset role;
select is((select count(*)::int from public.leads where source_call_id = 'c1000000-0000-4000-8000-000000000016'), 1, 'F7: a new call after the job was closed does make one');

-- ------------------------------------------------------------ F6: member names without the service client
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select results_eq($$select user_id, display_name from public.tenant_member_names('11111111-1111-4111-8111-111111111111') order by user_id$$,
  $$values ('a0000000-0000-4000-8000-00000000000a'::uuid, 'owner-a'::text),
           ('a0000000-0000-4000-8000-00000000000c'::uuid, 'Sam Staff'::text),
           ('a0000000-0000-4000-8000-00000000000d'::uuid, 'Dee Second'::text),
           ('a0000000-0000-4000-8000-00000000000e'::uuid, 'manager-a'::text)$$,
  'F6: a member gets the active members with full_name, name, or the part of the email before @');
select is((select count(*)::int from jsonb_object_keys((select to_jsonb(t) from public.tenant_member_names('11111111-1111-4111-8111-111111111111') t limit 1))), 2,
  'F6: the answer has exactly two columns (no role, no email)');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.tenant_member_names('11111111-1111-4111-8111-111111111111')), 0, 'F6: a member of another tenant gets nothing');
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is((select count(*)::int from public.tenant_member_names('33333333-3333-4333-8333-333333333333')), 0, 'F6: a member of a suspended tenant is refused');
reset role;
set local role anon;
select throws_ok($$select * from public.tenant_member_names('11111111-1111-4111-8111-111111111111')$$, '42501', null, 'F6: anon cannot call it');
reset role;
select is((select proconfig from pg_proc where proname = 'tenant_member_names' and pronamespace = 'public'::regnamespace), array['search_path=""'],
  'F6: the function pins an empty search_path');

-- ------------------------------------------------------------ F9: New job gets a real Undo
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
insert into ids select 'u1', public.lead_create('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'Undo me');
select is(public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u1')), true, 'F9: the creator undoes a fresh new job');
select is((select count(*)::int from public.leads where id = (select v from ids where k = 'u1')), 0, 'F9: the job is gone');
select is((select count(*)::int from public.contact_events where lead_id = (select v from ids where k = 'u1')), 0, 'F9: and so is its creation history');
select ok(pg_temp.audit_state() like '%|lead.undo\_create|' || (select v::text from ids where k = 'u1'), 'F9: the undo is audited as lead.undo_create');
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u1'))$$, 'P0002', 'not_found', 'F9: undoing it twice is not_found');
insert into ids select 'u2', public.lead_create('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'Made by staff');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u2'))$$, 'P0002', 'not_found', 'F9: someone else cannot undo it');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.lead_undo_create('22222222-2222-4222-8222-222222222222', (select v from ids where k = 'u2'))$$, 'P0002', 'not_found', 'F9: another tenant gets the same answer');
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u2'))$$, 'P0002', 'not_found', 'F9: a non-member gets the same answer');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
insert into ids select 'u3', public.lead_create('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'Too old');
insert into ids select 'u4', public.lead_create('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'Stage moved');
insert into ids select 'u5', public.lead_create('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'Has a source call');
insert into ids select 'u6', public.lead_create('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'Has an assignee');
insert into ids select 'u7', public.lead_create('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'Has a next step');
insert into ids select 'u8', public.lead_create('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', 'Has a note');
reset role;
update public.leads set created_at = now() - interval '11 minutes' where id = (select v from ids where k = 'u3');
update public.leads set source_call_id = 'c1000000-0000-4000-8000-000000000011' where id = (select v from ids where k = 'u5');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.lead_set_stage('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u4'), 'contacted'), true, 'F9 setup: stage moved');
select is(public.lead_assign('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u6'), 'a0000000-0000-4000-8000-00000000000c'), true, 'F9 setup: assigned');
select isnt(public.lead_set_next_step('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u7'), 'Call back', null), null, 'F9 setup: next step set');
select isnt(public.contact_note_add('11111111-1111-4111-8111-111111111111', 'd1000000-0000-4000-8000-000000000003', (select v from ids where k = 'u8'), 'A note on the job SYNTH-U8'), null, 'F9 setup: note added');
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u3'))$$, 'P0002', 'not_found', 'F9: refused after 10 minutes');
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u4'))$$, 'P0002', 'not_found', 'F9: refused once the stage moved');
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u5'))$$, 'P0002', 'not_found', 'F9: refused when it has a source call');
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u6'))$$, 'P0002', 'not_found', 'F9: refused when it has an assignee');
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u7'))$$, 'P0002', 'not_found', 'F9: refused when it has a next step');
select throws_ok($$select public.lead_undo_create('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'u8'))$$, 'P0002', 'not_found', 'F9: refused when it has other history');
select is((select count(*)::int from public.leads where id in (select v from ids where k in ('u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8'))), 7, 'F9: every refused job was kept');
reset role;

select * from finish();
rollback;
