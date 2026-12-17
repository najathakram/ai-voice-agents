-- Round 2 backend (migration 20261215110000): Q78 an owner approves a price, or publishes the knowledge draft, only on what the screen
-- showed (a changed row is 55006 stale_version); Q79 a book_visit that was refused or failed runs again on the same call, a confirmed
-- or pending one is replayed; Q81 the index that serves visits_booked. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(26);

insert into auth.users (id, email, aud, role) values
  ('a0000000-0000-4000-8000-000000078001', 'owner@r2.synthetic.test', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000078002', 'manager@r2.synthetic.test', 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name, status) values ('a7800000-0000-4000-8000-000000000001', 'r2-alpha', 'R2 Alpha (synthetic)', 'active');
insert into public.memberships (tenant_id, user_id, role) values
  ('a7800000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000078001', 'owner'),
  ('a7800000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000078002', 'manager');
-- A draft price last changed in January: what the owner's screen showed.
insert into public.pricing_rules (id, tenant_id, service_key, label, unit, min_cents, max_cents, valid_from, status, updated_at) values
  ('d2000000-0000-4000-8000-000000007801', 'a7800000-0000-4000-8000-000000000001', 'gutters', 'Gutter cleaning', 'visit', 10000, 15000, '2026-01-01', 'draft', '2026-01-01 10:00:00+00');

create function pg_temp.as_user(p_who text) returns void language plpgsql as $f$
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', p_who, 'role', 'authenticated')::text, true);
end $f$;
grant execute on function pg_temp.as_user(text) to public;

-- ------------------------------------------------------------ Q78 prices
select is(to_regprocedure('public.pricing_rule_approve(uuid, uuid)') is null, true, 'the id-only approval is gone');
select pg_temp.as_user('a0000000-0000-4000-8000-000000078002');
-- The manager changes the figures meanwhile (the same id, edited in place).
select public.pricing_rule_save('a7800000-0000-4000-8000-000000000001',
  '{"id":"d2000000-0000-4000-8000-000000007801","service_key":"gutters","label":"Gutter cleaning","unit":"visit","min_cents":100,"max_cents":200,"valid_from":"2026-01-01"}'::jsonb);
select pg_temp.as_user('a0000000-0000-4000-8000-000000078001');
select throws_ok($$select public.pricing_rule_approve('a7800000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000007801', '2026-01-01 10:00:00+00')$$,
  '55006', 'stale_version', 'q78: a draft a manager changed meanwhile is refused as stale');
select throws_ok($$select public.pricing_rule_approve('a7800000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000007801', null)$$,
  '55006', 'stale_version', 'q78: an approval that carries nothing is refused too');
reset role;
select is((select status || '|' || min_cents from public.pricing_rules where id = 'd2000000-0000-4000-8000-000000007801'), 'draft|100', 'q78: the row is still a draft');
select pg_temp.as_user('a0000000-0000-4000-8000-000000078001');
select is(public.pricing_rule_approve('a7800000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000007801',
  (select updated_at from public.pricing_rules where id = 'd2000000-0000-4000-8000-000000007801')), true, 'q78: the owner approves what the screen showed');
reset role;
select is((select status from public.pricing_rules where id = 'd2000000-0000-4000-8000-000000007801'), 'approved', 'q78: it is approved');
-- Approving bumps updated_at in production; a retry after a lost response still carries the old value and must be answered true.
alter table public.pricing_rules disable trigger pricing_rules_guard;
update public.pricing_rules set updated_at = updated_at + interval '1 second' where id = 'd2000000-0000-4000-8000-000000007801';
alter table public.pricing_rules enable trigger pricing_rules_guard;
select pg_temp.as_user('a0000000-0000-4000-8000-000000078001');
select is(public.pricing_rule_approve('a7800000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000007801',
  (select updated_at - interval '1 second' from public.pricing_rules where id = 'd2000000-0000-4000-8000-000000007801')), true, 'q78: a retried approval of an approved rule is true, not stale');
reset role;
select pg_temp.as_user('a0000000-0000-4000-8000-000000078002');
select throws_ok($$select public.pricing_rule_approve('a7800000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000007801', now())$$,
  '42501', 'not_allowed', 'q78: a manager still cannot approve');
reset role;
-- A draft another tab deleted (retired) is answered "not a draft", not "stale": the stale tab is told the item is gone.
select pg_temp.as_user('a0000000-0000-4000-8000-000000078001');
select public.pricing_rule_retire('a7800000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000007801');
select throws_ok($$select public.pricing_rule_approve('a7800000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000007801', '2026-01-01 10:00:00+00')$$,
  '55000', 'not_draft', 'q78: approving a deleted draft from a stale tab is not_draft, not stale');
reset role;

-- ------------------------------------------------------------ Q78 knowledge
create temp table docs (k text primary key, v jsonb not null);
grant select on docs to authenticated;
insert into docs values
  ('a', '{"companyName":"Alpha","greeting":"Hi.","recordingNotice":null,"about":"One","services":[],"serviceArea":{"summary":"Here.","zips":[]},"faqs":[],"policies":[],"emergency":{"script":"","escalateTo":"callback"},"neverSay":[]}'),
  ('b', '{"companyName":"Alpha","greeting":"Hi.","recordingNotice":null,"about":"Two","services":[],"serviceArea":{"summary":"Here.","zips":[]},"faqs":[],"policies":[],"emergency":{"script":"","escalateTo":"callback"},"neverSay":[]}');
select pg_temp.as_user('a0000000-0000-4000-8000-000000078002');
select isnt(public.knowledge_draft_save('a7800000-0000-4000-8000-000000000001', (select v from docs where k = 'a')), null, 'a manager saves a draft (revision 1)');
select pg_temp.as_user('a0000000-0000-4000-8000-000000078001');
-- The owner's screen showed revision 1; the manager saves again (revision 2).
select pg_temp.as_user('a0000000-0000-4000-8000-000000078002');
select isnt(public.knowledge_draft_save('a7800000-0000-4000-8000-000000000001', (select v from docs where k = 'b'), 1), null, 'the manager saves again (revision 2)');
select pg_temp.as_user('a0000000-0000-4000-8000-000000078001');
select throws_ok($$select public.knowledge_publish('a7800000-0000-4000-8000-000000000001', 1, (select id from public.knowledge_versions where tenant_id = 'a7800000-0000-4000-8000-000000000001' and status = 'draft'))$$, '55006', 'stale_version', 'q78: publishing the revision the owner saw, after a change, is refused');
select throws_ok($$select public.knowledge_publish('a7800000-0000-4000-8000-000000000001', null, (select id from public.knowledge_versions where tenant_id = 'a7800000-0000-4000-8000-000000000001' and status = 'draft'))$$, '55006', 'stale_version', 'q78: a publish that carries no revision is refused');
reset role;
select is((select count(*)::int from public.knowledge_versions where tenant_id = 'a7800000-0000-4000-8000-000000000001' and status = 'draft'), 1, 'q78: the draft is still a draft');
select pg_temp.as_user('a0000000-0000-4000-8000-000000078001');
select is(public.knowledge_publish('a7800000-0000-4000-8000-000000000001', 2, (select id from public.knowledge_versions where tenant_id = 'a7800000-0000-4000-8000-000000000001' and status = 'draft')), 1, 'q78: the owner publishes the revision the screen showed');
select throws_ok($$select public.knowledge_publish('a7800000-0000-4000-8000-000000000001', 2, null)$$, 'P0002', 'no_draft', 'publishing with no draft is still no_draft');
-- A draft discarded and started again restarts at revision 1: the old (id, revision 1) must not publish the new draft.
select pg_temp.as_user('a0000000-0000-4000-8000-000000078002');
select isnt(public.knowledge_draft_save('a7800000-0000-4000-8000-000000000001', (select v from docs where k = 'a')), null, 'the manager starts another draft (revision 1)');
reset role;
insert into docs values ('old', to_jsonb((select id from public.knowledge_versions where tenant_id = 'a7800000-0000-4000-8000-000000000001' and status = 'draft')::text));
select pg_temp.as_user('a0000000-0000-4000-8000-000000078002');
select public.knowledge_draft_discard('a7800000-0000-4000-8000-000000000001');
select public.knowledge_draft_save('a7800000-0000-4000-8000-000000000001', (select v from docs where k = 'b'));
select pg_temp.as_user('a0000000-0000-4000-8000-000000078001');
select throws_ok($$select public.knowledge_publish('a7800000-0000-4000-8000-000000000001', 1, (select (v #>> '{}')::uuid from docs where k = 'old'))$$,
  '55006', 'stale_version', 'q78: a discarded draft''s id and revision do not publish the new draft');
reset role;

-- ------------------------------------------------------------ Q79 book_visit
create function pg_temp.t() returns uuid language sql as $f$ select 'a7800000-0000-4000-8000-000000000001'::uuid $f$;
-- One finished book_visit row with the given status, then the begin that follows it.
create function pg_temp.again(p_conv text, p_status text, p_reason text) returns boolean language plpgsql as $f$
declare v_id uuid;
begin
  select b.id into v_id from public.tool_call_begin_service(pg_temp.t(), p_conv, 'book_visit', 'k1', 'en', null) b;
  perform public.tool_call_finish_service(pg_temp.t(), v_id, p_status, p_reason, jsonb_build_object('status', p_status), 5);
  return (select b.is_new from public.tool_call_begin_service(pg_temp.t(), p_conv, 'book_visit', 'k1', 'en', null) b);
end $f$;
select is(pg_temp.again('r2-error', 'error', null), true, 'q79: a book_visit error is run again');
select is(pg_temp.again('r2-gone', 'unavailable', 'calendar_unavailable'), true, 'q79: a passing refusal (calendar unavailable) is run again');
select is(pg_temp.again('r2-slot', 'unavailable', 'slot_taken'), true, 'q79: a taken slot is looked at again');
select is(pg_temp.again('r2-offer', 'needs_info', 'not_offered'), true, 'q79: a not-offered refusal is run again');
select is(pg_temp.again('r2-ok', 'ok', null), false, 'q79: a confirmed booking is replayed, never run twice');
select is(pg_temp.again('r2-pending', 'pending', null), false, 'q79: a pending booking is replayed');
select results_eq($$select is_new, existing_result is null from public.tool_call_begin_service(pg_temp.t(), 'r2-error', 'book_visit', 'k1', 'en', null)$$,
  $$values (false, true)$$, 'q79: a run that has begun and not finished is answered pending, not started twice');

-- ------------------------------------------------------------ Q81
select is((select indexdef from pg_indexes where schemaname = 'public' and indexname = 'audit_log_appointment_confirmed_idx') ~ 'WHERE \(action = ''appointment.confirmed''', true,
  'q81: a partial index on the confirmed-visit audit rows exists');

select * from finish();
rollback;
