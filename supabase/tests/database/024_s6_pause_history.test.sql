-- S6-F2: pause history. (1) The Undo of a resume never reopens a manual pause when a later manual pause exists, so two
-- manual pauses of one business never overlap. (2) The times of the history never run backwards, also when a change
-- that waited for the business lock is written after a later-timed one. Synthetic data only. One transaction; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(10);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('f0000000-0000-4000-8000-0000000000f1', 'owner-f@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('e0000000-0000-4000-8000-0000000000e1', 'owner-e@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, timezone, status, voicemail_number) values
  ('66666666-6666-4666-8666-6666666666f6', 'history-foxtrot', 'History Foxtrot (synthetic)', 'America/New_York', 'active', '+15550100666'),
  ('77777777-7777-4777-8777-7777777777f7', 'history-golf', 'History Golf (synthetic)', 'America/New_York', 'active', '+15550100777'),
  ('55555555-5555-4555-8555-5555555555e5', 'history-echo', 'History Echo (synthetic)', 'America/New_York', 'active', '+15550100555');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('66666666-6666-4666-8666-6666666666f6', 'f0000000-0000-4000-8000-0000000000f1', 'owner', true),
  ('77777777-7777-4777-8777-7777777777f7', 'f0000000-0000-4000-8000-0000000000f1', 'owner', true),
  ('55555555-5555-4555-8555-5555555555e5', 'e0000000-0000-4000-8000-0000000000e1', 'owner', true);

create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated, service_role;
-- Manual rows of one business that share a moment (read as the database owner).
create function pg_temp.manual_overlaps(p uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.receptionist_pauses x
  join public.receptionist_pauses y on y.tenant_id = x.tenant_id and y.id <> x.id and y.kind = 'manual'
  where x.tenant_id = p and x.kind = 'manual'
    and x.started_at < coalesce(y.ended_at, 'infinity') and y.started_at < coalesce(x.ended_at, 'infinity');
$f$;
create function pg_temp.is_open(p_id uuid) returns boolean language sql security definer set search_path = '' as $f$
  select ended_at is null from public.receptionist_pauses where id = p_id;
$f$;
grant execute on function pg_temp.manual_overlaps(uuid), pg_temp.is_open(uuid) to public;

-- ------------------------------------------------------------ Undo of a resume with a later pause (rows 50 s and 30 s old)
set local role authenticated;
set local request.jwt.claims = '{"sub":"f0000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
insert into answers select 'a', public.pause_now('66666666-6666-4666-8666-6666666666f6');
insert into answers select 'ra', public.pause_resume('66666666-6666-4666-8666-6666666666f6');
insert into answers select 'b', public.pause_now('66666666-6666-4666-8666-6666666666f6');
insert into answers select 'rb', public.pause_resume('66666666-6666-4666-8666-6666666666f6');
reset role;
-- Pause A ran from 50 s to 30 s ago, pause B from 30 s to 10 s ago: both resumes are inside the 60-second Undo window.
update public.receptionist_pauses set started_at = now() - interval '50 seconds', ended_at = now() - interval '30 seconds'
  where id = (select (v->>'id')::uuid from answers where k = 'a');
update public.receptionist_pauses set started_at = now() - interval '30 seconds', ended_at = now() - interval '10 seconds'
  where id = (select (v->>'id')::uuid from answers where k = 'b');
set local role authenticated;
set local request.jwt.claims = '{"sub":"f0000000-0000-4000-8000-0000000000f1","role":"authenticated"}';
select is(public.pause_reopen('66666666-6666-4666-8666-6666666666f6', array[(select (v->>'id')::uuid from answers where k = 'a')])->>'error', 'expired',
  'the Undo of the first resume is refused when a later manual pause exists');
insert into answers select 'both', public.pause_reopen('66666666-6666-4666-8666-6666666666f6',
  array[(select (v->>'id')::uuid from answers where k = 'a'), (select (v->>'id')::uuid from answers where k = 'b')]);
select is((select v->>'ok' from answers where k = 'both'), 'true', 'a call naming both reopens the one that may come back');
select is((select v->'ids' from answers where k = 'both'), jsonb_build_array((select v->>'id' from answers where k = 'b')),
  'and that is the later pause only');
select is(pg_temp.is_open((select (v->>'id')::uuid from answers where k = 'a')), false, 'the earlier pause stays ended');
select is(pg_temp.is_open((select (v->>'id')::uuid from answers where k = 'b')), true, 'the later pause is open again');
select is(pg_temp.manual_overlaps('66666666-6666-4666-8666-6666666666f6'), 0, 'no two manual pauses of the business share a moment');

-- ------------------------------------------------------------ the same, back to back in one transaction (equal times)
insert into answers select 'ga', public.pause_now('77777777-7777-4777-8777-7777777777f7');
insert into answers select 'gra', public.pause_resume('77777777-7777-4777-8777-7777777777f7');
insert into answers select 'gb', public.pause_now('77777777-7777-4777-8777-7777777777f7');
insert into answers select 'grb', public.pause_resume('77777777-7777-4777-8777-7777777777f7');
select is(public.pause_reopen('77777777-7777-4777-8777-7777777777f7', array[(select (v->>'id')::uuid from answers where k = 'ga')])->>'error', 'expired',
  'a later pause that starts the moment the first ended still blocks the first one''s Undo');
select is(pg_temp.is_open((select (v->>'id')::uuid from answers where k = 'ga')), false, 'and the first pause stays ended');

-- ------------------------------------------------------------ history times never run backwards
-- A change that waited for the business lock is written after a later-timed one: modelled by a start entry timed
-- after this transaction began, then a real resume.
reset role;
insert into public.receptionist_pauses (id, tenant_id, kind, started_at, created_by) values
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01', '55555555-5555-4555-8555-5555555555e5', 'manual', now() + interval '2 seconds', 'e0000000-0000-4000-8000-0000000000e1');
insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, resource_type, resource_id, metadata, created_at) values
  ('55555555-5555-4555-8555-5555555555e5', 'e0000000-0000-4000-8000-0000000000e1', 'user', 'pause.started', 'pause',
   'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01', '{"pause_id":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01","kind":"manual"}', now() + interval '2 seconds');
set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-0000000000e1","role":"authenticated"}';
select is(public.pause_resume('55555555-5555-4555-8555-5555555555e5')->>'ok', 'true', 'the resume is written after the later-timed start');
select is((select bool_and(cur <= prev) from (
             select (e->>'at')::timestamptz as cur, lag((e->>'at')::timestamptz) over (order by ord) as prev
             from jsonb_array_elements(public.pause_history('55555555-5555-4555-8555-5555555555e5')) with ordinality t(e, ord)) s
           where prev is not null), true, 'the history lists the resume no earlier than the start before it');

select * from finish();
rollback;
