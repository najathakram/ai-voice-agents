-- Receptionist (migration 20261212010000): grants and RLS, knowledge draft/publish/restore, Spanish review bound to
-- the English hash, prices, tool credentials and calls, one job per conversation, intents, releases.
-- Synthetic data only (555-01xx numbers).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(131);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-000000000a01', 'owner-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-000000000a02', 'manager-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-000000000a03', 'staff-a@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-000000000b01', 'owner-b@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('c0000000-0000-4000-8000-000000000c01', 'admin@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111111', 'recv-alpha', 'Recv Alpha (synthetic)', 'active', 'America/Los_Angeles'),
  ('22222222-2222-4222-8222-222222222222', 'recv-bravo', 'Recv Bravo (synthetic)', 'active', 'America/New_York');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-000000000a01', 'owner', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-000000000a02', 'manager', true),
  ('11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-000000000a03', 'staff', true),
  ('22222222-2222-4222-8222-222222222222', 'b0000000-0000-4000-8000-000000000b01', 'owner', true);
insert into public.platform_admins (user_id) values ('c0000000-0000-4000-8000-000000000c01');
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('aaaaaaaa-0000-4000-8000-0000000009a1', '11111111-1111-4111-8111-111111111111', 'proj_recv_a', 'agent_recv_a', 'alpha-receptionist', 'active');

-- Documents the tests save. c1 and c2 differ only in the English "about".
create temp table docs (k text primary key, v jsonb not null);
grant select on docs to authenticated;
insert into docs values
  ('c1', '{"companyName":"Alpha Builders","greeting":"Thanks for calling.","recordingNotice":null,"about":"Año ñandú",
    "services":[{"id":"roof-repair","name":"Roof repair","description":"Leaks and flashing.","offered":true}],
    "serviceArea":{"summary":"Springfield and nearby.","zips":["62701"]},
    "faqs":[{"id":"hours","question":"When are you open?","answer":"Weekdays."},{"id":"warranty","question":"Is work guaranteed?","answer":"Yes."}],
    "policies":[],"emergency":{"script":"","escalateTo":"callback"},"neverSay":[]}'),
  ('c2', '{"companyName":"Alpha Builders","greeting":"Thanks for calling.","recordingNotice":null,"about":"Año ñandú and more",
    "services":[{"id":"roof-repair","name":"Roof repair","description":"Leaks and flashing.","offered":true}],
    "serviceArea":{"summary":"Springfield and nearby.","zips":["62701"]},
    "faqs":[{"id":"hours","question":"When are you open?","answer":"Weekdays."},{"id":"warranty","question":"Is work guaranteed?","answer":"Yes."}],
    "policies":[],"emergency":{"script":"","escalateTo":"callback"},"neverSay":[]}'),
  ('dup', '{"companyName":"A","greeting":"G","recordingNotice":null,"about":"","services":[],
    "serviceArea":{"summary":"","zips":[]},
    "faqs":[{"id":"hours","question":"Q1","answer":"A1"},{"id":"hours","question":"Q2","answer":"A2"}],
    "policies":[],"emergency":{"script":"","escalateTo":"callback"},"neverSay":[]}'),
  ('badid', '{"companyName":"A","greeting":"G","recordingNotice":null,"about":"",
    "services":[{"id":"Bad Id","name":"N","description":"","offered":true}],
    "serviceArea":{"summary":"","zips":[]},"faqs":[],"policies":[],"emergency":{"script":"","escalateTo":"callback"},"neverSay":[]}');

create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;

-- ------------------------------------------------------------ structure and grants
select is((select count(*)::int from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity
           and relname in ('knowledge_versions', 'knowledge_translations', 'pricing_rules', 'transfer_destinations', 'phone_numbers',
                           'tool_credentials', 'tool_calls', 'conversation_intents', 'agent_releases')), 9,
  'RLS is on for all nine receptionist tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee = 'authenticated' and privilege_type <> 'SELECT'
             and table_name in ('knowledge_versions', 'knowledge_translations', 'pricing_rules', 'transfer_destinations', 'phone_numbers',
                                'tool_credentials', 'tool_calls', 'conversation_intents', 'agent_releases')), 0,
  'authenticated has SELECT only on the receptionist tables');
select is((select count(*)::int from information_schema.role_table_grants
           where table_schema = 'public' and grantee = 'anon'
             and table_name in ('knowledge_versions', 'knowledge_translations', 'pricing_rules', 'transfer_destinations', 'phone_numbers',
                                'tool_credentials', 'tool_calls', 'conversation_intents', 'agent_releases')), 0,
  'anon has nothing on the receptionist tables');
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('tool_credential_lookup_service', 'tool_credential_rotate_service', 'tool_call_begin_service',
                               'tool_call_finish_service', 'tool_conversation_lang_service', 'lead_upsert_for_conversation_service',
                               'callback_request_service', 'urgent_intent_service', 'agent_release_create_service',
                               'link_conversation_artifacts_service', 'phone_number_set_forwarding_service')
             and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))), 0,
  'no service-role function of the receptionist is executable by members or anon');
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('tool_credential_lookup_service', 'tool_credential_rotate_service', 'tool_call_begin_service',
                               'tool_call_finish_service', 'tool_conversation_lang_service', 'lead_upsert_for_conversation_service',
                               'callback_request_service', 'urgent_intent_service', 'agent_release_create_service',
                               'link_conversation_artifacts_service', 'phone_number_set_forwarding_service')
             and has_function_privilege('service_role', p.oid, 'execute')), 11,
  'the service role can run all eleven');
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('knowledge_draft_save', 'knowledge_draft_discard', 'knowledge_publish', 'knowledge_restore',
                               'knowledge_translation_review', 'pricing_rule_save', 'pricing_rule_approve', 'pricing_rule_retire',
                               'transfer_destination_save', 'transfer_destination_set_active', 'phone_number_save', 'agent_release_approve')
             and p.prosecdef and p.proconfig @> array['search_path=""']
             and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')), 12,
  'the twelve member functions are SECURITY DEFINER with an empty search_path, for members and not anon');

-- ------------------------------------------------------------ tool credentials
select isnt(public.tool_credential_rotate_service('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-0000000009a1', repeat('a', 64), null),
  null, 'a credential is stored');
select is((select count(*)::int from public.tool_credentials where tenant_id = '11111111-1111-4111-8111-111111111111'), 1, 'one credential row');
select throws_ok($$select public.tool_credential_rotate_service('22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-0000000009a1', repeat('b', 64), null)$$,
  'P0002', 'not_found', 'an agent of another tenant cannot be given a key');
select throws_ok($$select public.tool_credential_rotate_service('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-0000000009a1', 'plain-secret', null)$$,
  '22023', 'invalid_hash', 'only a sha256 hex digest is accepted');
select isnt(public.tool_credential_rotate_service('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-0000000009a1', repeat('c', 64), null),
  null, 'rotate adds a second key');
select results_eq($$select secret_hash, revoked from public.tool_credential_lookup_service('aaaaaaaa-0000-4000-8000-0000000009a1')$$,
  $$values (repeat('c', 64), false), (repeat('a', 64), true)$$,
  'lookup is newest first and the older key is revoked');

set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a03","role":"authenticated"}';
select throws_ok($$select secret_hash from public.tool_credentials$$, '42501', null, 'a member cannot read secret_hash');
select is((select count(id)::int from public.tool_credentials), 0, 'staff sees no credential rows at all');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
select is((select count(id)::int from public.tool_credentials), 2, 'an owner sees the rows without the hash');
select throws_ok($$select secret_hash from public.tool_credentials$$, '42501', null, 'not even an owner can read secret_hash');
reset role;

-- ------------------------------------------------------------ knowledge: draft, save rules
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
insert into ids select 'd1', public.knowledge_draft_save('11111111-1111-4111-8111-111111111111', (select v from docs where k = 'c1'));
select isnt((select v from ids where k = 'd1'), null, 'owner saves a draft');
select is((select version from public.knowledge_versions where id = (select v from ids where k = 'd1')), 1, 'the first draft is version 1');
select throws_ok($$select public.knowledge_draft_save('11111111-1111-4111-8111-111111111111', (select v from docs where k = 'dup'))$$,
  '22023', 'duplicate_id', 'a save with two faqs sharing an id is refused');
select throws_ok($$select public.knowledge_draft_save('11111111-1111-4111-8111-111111111111', (select v from docs where k = 'badid'))$$,
  '22023', 'invalid_item_id', 'an item id outside the slug grammar is refused');
select is((select content #>> '{about}' from public.knowledge_versions where id = (select v from ids where k = 'd1')), 'Año ñandú',
  'the refused saves left the draft as it was');
select throws_ok($$select public.knowledge_draft_save('11111111-1111-4111-8111-111111111111', (select v from docs where k = 'c1'), 0)$$,
  '55006', 'stale_version', 'a save made from an older revision is refused');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a03","role":"authenticated"}';
select throws_ok($$select public.knowledge_draft_save('11111111-1111-4111-8111-111111111111', (select v from docs where k = 'c1'))$$,
  '42501', 'not_allowed', 'staff cannot save a draft');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
insert into ids select 'd1b', public.knowledge_draft_save('11111111-1111-4111-8111-111111111111', (select v from docs where k = 'c1'));
select is((select v from ids where k = 'd1b'), (select v from ids where k = 'd1'), 'a manager saves into the same single draft');
select is((select count(*)::int from public.knowledge_versions where status = 'draft'), 1, 'one draft per tenant');
reset role;
select throws_ok($$insert into public.knowledge_versions (tenant_id, version, status, content)
  values ('11111111-1111-4111-8111-111111111111', 9, 'draft', '{}')$$, '23505', null, 'a second draft is refused by the database');

-- ------------------------------------------------------------ Spanish review bound to the English hash
select is(encode(sha256(convert_to('Año ñandú', 'UTF8')), 'hex'), 'f6609f46fd396b41042620956e4ccade2b2fc2e0b8ade59b044ad1c5a6bb6825',
  'the hash of the English text is sha256 of its UTF-8 bytes');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
insert into ids select 't1', public.knowledge_translation_review('11111111-1111-4111-8111-111111111111', 'about',
  'f6609f46fd396b41042620956e4ccade2b2fc2e0b8ade59b044ad1c5a6bb6825', 'Año ñandú en español');
select isnt((select v from ids where k = 't1'), null, 'a manager reviews the Spanish for the English they saw');
select is((select reviewed_by from public.knowledge_translations where id = (select v from ids where k = 't1')),
  'a0000000-0000-4000-8000-000000000a02'::uuid, 'the reviewer is the signed-in user');
insert into ids select 't2', public.knowledge_translation_review('11111111-1111-4111-8111-111111111111', 'services[roof-repair].name',
  encode(sha256(convert_to('Roof repair', 'UTF8')), 'hex'), 'Reparación de techos');
select isnt((select v from ids where k = 't2'), null, 'a service name path is reviewed');
select throws_ok($$select public.knowledge_translation_review('11111111-1111-4111-8111-111111111111', 'about', repeat('0', 64), 'Texto')$$,
  'P0002', 'not_found', 'a review with a hash that is not the draft English is refused');
select throws_ok($$select public.knowledge_translation_review('11111111-1111-4111-8111-111111111111', 'faqs[nope].answer', repeat('0', 64), 'Texto')$$,
  'P0002', 'not_found', 'an unknown path gets the same answer');
select throws_ok($$select public.knowledge_translation_review('11111111-1111-4111-8111-111111111111', 'services[roof-repair].name', 'e8aed7288c2daf87c6ab1267e699adb5e42c0dcf857448971b4c66d9df1ce948', repeat('x', 81))$$,
  'P0002', 'not_found', 'Spanish longer than the English field allows gets the same answer');
select throws_ok($$select public.knowledge_translation_review('11111111-1111-4111-8111-111111111111', 'about', 'f6609f46fd396b41042620956e4ccade2b2fc2e0b8ade59b044ad1c5a6bb6825', '   ')$$,
  '22023', null, 'an empty Spanish text is invalid input');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a03","role":"authenticated"}';
select throws_ok($$select public.knowledge_translation_review('11111111-1111-4111-8111-111111111111', 'about', 'f6609f46fd396b41042620956e4ccade2b2fc2e0b8ade59b044ad1c5a6bb6825', 'Texto')$$,
  '42501', 'not_allowed', 'staff cannot review Spanish');
reset role;
select is((select count(*)::int from public.knowledge_translations where tenant_id = '11111111-1111-4111-8111-111111111111'), 2,
  'only the two good reviews left a row');

-- ------------------------------------------------------------ publish (owner only)
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
select throws_ok($$select public.knowledge_publish('11111111-1111-4111-8111-111111111111', 1, null)$$, '42501', 'not_allowed', 'a manager cannot publish');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-000000000b01","role":"authenticated"}';
select throws_ok($$select public.knowledge_publish('11111111-1111-4111-8111-111111111111', 1, null)$$, '42501', 'not_allowed', 'another tenant owner cannot publish');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
select is(public.knowledge_publish('11111111-1111-4111-8111-111111111111', (select revision from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and status = 'draft'), (select id from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and status = 'draft')), 1, 'the owner publishes version 1');
select throws_ok($$select public.knowledge_publish('11111111-1111-4111-8111-111111111111', 1, null)$$, 'P0002', 'no_draft', 'publishing with no draft is refused');
reset role;
select is((select published_at is not null from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and version = 1), true,
  'publish sets published_at');
select throws_ok($$insert into public.knowledge_versions (tenant_id, version, status, content, published_at)
  values ('11111111-1111-4111-8111-111111111111', 9, 'published', '{}', now())$$, '23505', null, 'a second published row is refused by the database');

-- Serving rule (decision, Storage): newest row for the path, en_sha256 = sha256(current published English),
-- reviewed_at <= published_at.
create function pg_temp.servable(p_path text) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.knowledge_translations t
  join public.knowledge_versions k on k.tenant_id = t.tenant_id and k.status = 'published'
  where t.tenant_id = '11111111-1111-4111-8111-111111111111' and t.path = p_path
    and t.en_sha256 = encode(sha256(convert_to(private.knowledge_text_at(k.content, p_path), 'UTF8')), 'hex')
    and t.reviewed_at <= k.published_at;
$f$;
-- Explicit times: published a day ago; one review an hour before it, one an hour after it.
update public.knowledge_versions set published_at = now() - interval '1 day' where tenant_id = '11111111-1111-4111-8111-111111111111' and version = 1;
update public.knowledge_translations set reviewed_at = now() - interval '25 hours' where tenant_id = '11111111-1111-4111-8111-111111111111' and path = 'about';
update public.knowledge_translations set reviewed_at = now() - interval '23 hours' where tenant_id = '11111111-1111-4111-8111-111111111111' and path = 'services[roof-repair].name';
select is(pg_temp.servable('about'), 1, 'a translation reviewed before published_at is servable');
select is(pg_temp.servable('services[roof-repair].name'), 0, 'a translation reviewed after published_at is NOT servable');

-- ------------------------------------------------------------ a draft save never touches translations
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
insert into ids select 'd2', public.knowledge_draft_save('11111111-1111-4111-8111-111111111111', (select v from docs where k = 'c2'));
select is((select version from public.knowledge_versions where id = (select v from ids where k = 'd2')), 2, 'the next draft is version 2');
reset role;
select is((select count(*)::int from public.knowledge_translations where tenant_id = '11111111-1111-4111-8111-111111111111'), 2,
  'a draft save with changed English created no translation row');
select is((select es_text from public.knowledge_translations where path = 'about' and tenant_id = '11111111-1111-4111-8111-111111111111'),
  'Año ñandú en español', 'and changed none');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
select throws_ok($$select public.knowledge_translation_review('11111111-1111-4111-8111-111111111111', 'about', 'f6609f46fd396b41042620956e4ccade2b2fc2e0b8ade59b044ad1c5a6bb6825', 'Texto viejo')$$,
  'P0002', 'not_found', 'a review with a superseded English hash is refused, the same answer as an unknown path');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
select is(public.knowledge_publish('11111111-1111-4111-8111-111111111111', (select revision from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and status = 'draft'), (select id from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and status = 'draft')), 2, 'the owner publishes version 2');
reset role;
select is((select status from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and version = 1), 'archived',
  'the old published row is archived');
select is(pg_temp.servable('about'), 0, 'the Spanish for the old English is not servable after the English changed');
update public.knowledge_versions set published_at = now() - interval '1 hour' where tenant_id = '11111111-1111-4111-8111-111111111111' and version = 2;
select is(pg_temp.servable('services[roof-repair].name'), 1, 'a field whose English did not change keeps its Spanish once the new publish time is after its review');

-- ------------------------------------------------------------ restore, then publish
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a03","role":"authenticated"}';
select throws_ok($$select public.knowledge_restore('11111111-1111-4111-8111-111111111111', 1)$$, '42501', 'not_allowed', 'staff cannot restore');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
select throws_ok($$select public.knowledge_restore('11111111-1111-4111-8111-111111111111', 99)$$, 'P0002', 'not_found', 'restoring an unknown version is refused');
insert into ids select 'd3', public.knowledge_restore('11111111-1111-4111-8111-111111111111', 1);
select isnt((select v from ids where k = 'd3'), null, 'restore copies version 1 into a new draft');
select is((select content ->> 'about' from public.knowledge_versions where id = (select v from ids where k = 'd3')), 'Año ñandú', 'the draft holds the old English');
select throws_ok($$select public.knowledge_restore('11111111-1111-4111-8111-111111111111', 1)$$, '55000', 'draft_exists', 'restore never replaces a draft');
select is(public.knowledge_publish('11111111-1111-4111-8111-111111111111', (select revision from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and status = 'draft'), (select id from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and status = 'draft')), 3, 'the restored draft publishes as version 3');
reset role;
select is((select published_at is not null from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and version = 3), true,
  'the restored version publishes with a published_at');
update public.knowledge_versions set published_at = now() - interval '10 minutes' where tenant_id = '11111111-1111-4111-8111-111111111111' and version = 3;
select is(pg_temp.servable('about'), 1, 'the Spanish whose English matches (reviewed before the new publish time) is servable again after restore and publish');
insert into public.knowledge_translations (tenant_id, path, en_sha256, es_text, reviewed_by, reviewed_at) values
  ('11111111-1111-4111-8111-111111111111', 'services[roof-repair].description',
   encode(sha256(convert_to('Leaks and flashing.', 'UTF8')), 'hex'), 'Goteras y tapajuntas.', 'a0000000-0000-4000-8000-000000000a02', now() + interval '1 hour');
select is(pg_temp.servable('services[roof-repair].description'), 0, 'a review made after the release is not heard until the next publish');
select is((select count(*)::int from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and status = 'published'), 1,
  'still one published version');

-- ------------------------------------------------------------ discard
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
insert into ids select 'd4', public.knowledge_draft_save('11111111-1111-4111-8111-111111111111', (select v from docs where k = 'c2'));
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a03","role":"authenticated"}';
select throws_ok($$select public.knowledge_draft_discard('11111111-1111-4111-8111-111111111111')$$, '42501', 'not_allowed', 'staff cannot discard');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
select is(public.knowledge_draft_discard('11111111-1111-4111-8111-111111111111'), true, 'a manager discards the draft');
select is(public.knowledge_draft_discard('11111111-1111-4111-8111-111111111111'), false, 'discarding again changes nothing');
reset role;

-- ------------------------------------------------------------ prices
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
insert into ids select 'p1', public.pricing_rule_save('11111111-1111-4111-8111-111111111111',
  '{"service_key":"roof-repair","label":"Roof repair visit","label_es":"Visita de reparación","unit":"visit","min_cents":150000,"max_cents":450000,"min_quantity":1,"max_quantity":4,"assumptions":"Asphalt shingles.","valid_from":"2026-01-01"}');
select isnt((select v from ids where k = 'p1'), null, 'a manager saves a draft price rule');
select is((select status from public.pricing_rules where id = (select v from ids where k = 'p1')), 'draft', 'a saved rule is always a draft');
select throws_ok($$select public.pricing_rule_save('11111111-1111-4111-8111-111111111111',
  '{"service_key":"roof-repair","label":"Bad","unit":"visit","min_cents":500,"max_cents":100,"valid_from":"2026-01-01"}')$$,
  '23514', null, 'min_cents above max_cents is refused');
select throws_ok($$select public.pricing_rule_save('11111111-1111-4111-8111-111111111111',
  '{"service_key":"roof-repair","label":"Bad","unit":"visit","min_cents":100,"max_cents":500,"min_quantity":5,"max_quantity":2,"valid_from":"2026-01-01"}')$$,
  '23514', null, 'min_quantity above max_quantity is refused');
select throws_ok($$select public.pricing_rule_save('11111111-1111-4111-8111-111111111111',
  '{"service_key":"roof-repair","label":"Bad","unit":"visit","min_cents":10.5,"max_cents":500,"valid_from":"2026-01-01"}')$$,
  '22023', 'invalid_rule', 'a price that is not whole cents is invalid');
select throws_ok($$select public.pricing_rule_approve('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'p1'), now())$$,
  '42501', 'not_allowed', 'a manager cannot approve a price');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-000000000b01","role":"authenticated"}';
select throws_ok($$select public.pricing_rule_approve('22222222-2222-4222-8222-222222222222', (select v from ids where k = 'p1'), now())$$,
  'P0002', 'not_found', 'another tenant owner using the id of this rule gets not_found');
select throws_ok($$select public.pricing_rule_approve('22222222-2222-4222-8222-222222222222', '99999999-9999-4999-8999-999999999999', now())$$,
  'P0002', 'not_found', 'an unknown id gets the same answer');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
select is(public.pricing_rule_approve('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'p1'), (select updated_at from public.pricing_rules where id = (select v from ids where k = 'p1'))), true, 'the owner approves');
select is((select status || '|' || (approved_by = 'a0000000-0000-4000-8000-000000000a01')::text from public.pricing_rules where id = (select v from ids where k = 'p1')),
  'approved|true', 'the rule is approved by the owner');
insert into ids select 'p2', public.pricing_rule_save('11111111-1111-4111-8111-111111111111',
  ('{"id":"' || (select v::text from ids where k = 'p1') || '","service_key":"roof-repair","label":"Roof repair visit","unit":"visit","min_cents":160000,"max_cents":450000,"valid_from":"2026-01-01"}')::jsonb);
select isnt((select v from ids where k = 'p2'), (select v from ids where k = 'p1'), 'an edit of an approved rule is a new draft rule');
select is((select min_cents from public.pricing_rules where id = (select v from ids where k = 'p1')), 150000::bigint, 'the approved rule is unchanged');
reset role;
select throws_ok($$update public.pricing_rules set max_cents = 1 where id = (select v from ids where k = 'p1')$$,
  '55000', 'rule_locked', 'an approved rule cannot be edited, even by a direct update');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
select is(public.pricing_rule_retire('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'p1')), true, 'a manager retires an approved rule');
select is((select status from public.pricing_rules where id = (select v from ids where k = 'p1')), 'retired', 'the rule is retired');
reset role;
select throws_ok($$update public.pricing_rules set status = 'approved' where id = (select v from ids where k = 'p1')$$,
  '55000', 'rule_locked', 'a retired rule never comes back');

-- ------------------------------------------------------------ transfers, numbers, releases
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
select throws_ok($$select public.transfer_destination_save('11111111-1111-4111-8111-111111111111', 'Front desk', '+15550170001')$$,
  '42501', 'not_allowed', 'a manager cannot add a transfer destination');
select isnt(public.phone_number_save('11111111-1111-4111-8111-111111111111', '+15550170010', 'Synthetic carrier', null),
  null, 'a manager saves a phone number');
select is((select forwarding_did from public.phone_numbers where public_number = '+15550170010'), null, 'a member save never sets forwarding_did');
select throws_ok($$select public.phone_number_save('11111111-1111-4111-8111-111111111111', '+15550170010', '+15550170011', 'x', null)$$,
  '42883', null, 'the member function has no forwarding number argument');
select is(has_function_privilege('authenticated', 'public.phone_number_set_forwarding_service(uuid, text, text)', 'execute'), false, 'members cannot set a forwarding number');
reset role;
select is(public.phone_number_set_forwarding_service('11111111-1111-4111-8111-111111111111', '+15550170010', '+15550170011') is not null, true, 'the service role sets it');
set local role authenticated;
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-000000000b01","role":"authenticated"}';
select throws_ok($$select public.phone_number_save('22222222-2222-4222-8222-222222222222', '+15550170010', 'x', null)$$,
  '22023', 'number_unavailable', 'another tenant cannot save a public number a tenant already holds, and the answer names no tenant');
select throws_ok($$select public.phone_number_save('22222222-2222-4222-8222-222222222222', '+15550170011', 'x', null)$$,
  '22023', 'number_unavailable', 'nor can it claim our forwarding number as its public number');
reset role;
select throws_ok($$select public.phone_number_set_forwarding_service('11111111-1111-4111-8111-111111111111', '+15550170010', '+15550170010')$$,
  '22023', 'number_unavailable', 'a forwarding number cannot equal a saved public number');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a01","role":"authenticated"}';
insert into ids select 'x1', public.transfer_destination_save('11111111-1111-4111-8111-111111111111', 'Front desk', '+15550170001');
select isnt((select v from ids where k = 'x1'), null, 'the owner adds a transfer destination');
select throws_ok($$select public.transfer_destination_save('11111111-1111-4111-8111-111111111111', 'Bad', '555')$$, '22023', 'invalid_destination', 'a number that is not E.164 is invalid');
select is(public.transfer_destination_set_active('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'x1'), false), true, 'the owner turns it off');
reset role;
select is((select active from public.transfer_destinations where id = (select v from ids where k = 'x1')), false, 'the destination is off');

insert into ids select 'r1', public.agent_release_create_service('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-0000000009a1',
  (select id from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and version = 3),
  '{"system_prompt":"synthetic"}', repeat('d', 64), '{"safety_gas":"x"}', '{"ready":1,"total":2,"missingCore":[]}', array[]::text[]);
select throws_ok($$select public.agent_release_create_service('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-0000-4000-8000-0000000009a1',
  (select id from public.knowledge_versions where tenant_id = '11111111-1111-4111-8111-111111111111' and version = 3),
  '{}', repeat('d', 64), '{}', '{}', array['fr'])$$, '23514', null, 'only es may be an additional language');
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-000000000a02","role":"authenticated"}';
select throws_ok($$select public.agent_release_approve('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'r1'))$$,
  '42501', 'not_allowed', 'a manager cannot approve a release');
select set_config('request.jwt.claims', json_build_object('sub', 'c0000000-0000-4000-8000-000000000c01', 'role', 'authenticated', 'iat', extract(epoch from now())::bigint, 'aal', 'aal2', 'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true); -- S6 B4: a platform admin needs aal2 and a fresh totp
select is(public.agent_release_approve('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'r1')), true, 'a platform admin approves a release');
reset role;
select is((select actor_kind from public.audit_log where action = 'agent_release.approved' and tenant_id = '11111111-1111-4111-8111-111111111111'),
  'platform_admin', 'the audit row says platform admin');

-- ------------------------------------------------------------ tool calls
select is((select count(*)::int from public.tool_call_begin_service('11111111-1111-4111-8111-111111111111', 'conv_recv_1', 'knowledge', 'rk1', 'en', 'hours') where existing_result is null), 1,
  'a first begin has no stored result');
insert into ids select 'tc1', (select id from public.tool_call_begin_service('11111111-1111-4111-8111-111111111111', 'conv_recv_1', 'knowledge', 'rk1', 'en', 'hours'));
select is((select count(*)::int from public.tool_calls where tenant_id = '11111111-1111-4111-8111-111111111111' and provider_conversation_id = 'conv_recv_1'), 1,
  'the same key made one row');
select throws_ok($$insert into public.tool_calls (tenant_id, provider_conversation_id, tool, request_key, lang)
  values ('11111111-1111-4111-8111-111111111111', 'conv_recv_1', 'knowledge', 'rk1', 'en')$$, '23505', null,
  'tool_calls is unique on tenant, conversation, tool and request key');
select lives_ok($$select public.tool_call_finish_service('11111111-1111-4111-8111-111111111111', (select v from ids where k = 'tc1'), 'ok', null, '{"say":"hi"}', 120)$$,
  'a call is finished with its result');
select is((select existing_result ->> 'say' from public.tool_call_begin_service('11111111-1111-4111-8111-111111111111', 'conv_recv_1', 'knowledge', 'rk1', 'en', 'hours')),
  'hi', 'the same key returns the stored answer');
select is(public.tool_conversation_lang_service('11111111-1111-4111-8111-111111111111', 'conv_recv_1'), null, 'no es call yet: not sticky');
select isnt((select id from public.tool_call_begin_service('11111111-1111-4111-8111-111111111111', 'conv_recv_1', 'pricing', 'rk2', 'es', null)), null, 'an es call is recorded');
select is(public.tool_conversation_lang_service('11111111-1111-4111-8111-111111111111', 'conv_recv_1'), 'es', 'after one es call the conversation is Spanish');
select is(public.tool_conversation_lang_service('22222222-2222-4222-8222-222222222222', 'conv_recv_1'), null, 'another tenant is not affected by the same conversation id');
select throws_ok($$select * from public.tool_call_begin_service('11111111-1111-4111-8111-111111111111', 'conv_recv_1', 'knowledge', 'rk3', 'fr', null)$$,
  '22023', 'invalid_tool_call', 'a language other than en or es is invalid');

-- ------------------------------------------------------------ one job per conversation
insert into ids select 'l1', public.lead_upsert_for_conversation_service('11111111-1111-4111-8111-111111111111', 'conv_recv_2', '+15550180001',
  '{"name":"Pat Rivera","scope":"Roof leak over the kitchen"}');
select isnt((select v from ids where k = 'l1'), null, 'a lead is made from the caller number');
insert into ids select 'l2', public.lead_upsert_for_conversation_service('11111111-1111-4111-8111-111111111111', 'conv_recv_2', '+15550180001',
  '{"scope":null,"timeline":"This week"}');
select is((select v from ids where k = 'l2'), (select v from ids where k = 'l1'), 'a second call about the same conversation finds the same job');
select is((select count(*)::int from public.leads where tenant_id = '11111111-1111-4111-8111-111111111111' and source_conversation_id = 'conv_recv_2'), 1,
  'one job for the conversation');
select is((select scope || '|' || timeline from public.leads where id = (select v from ids where k = 'l1')), 'Roof leak over the kitchen|This week',
  'a later null never erased the scope, and the new value was added');
select is((select c.name from public.contacts c join public.leads l on l.contact_id = c.id where l.id = (select v from ids where k = 'l1')), 'Pat Rivera',
  'the customer was created with the caller name');
select throws_ok($$insert into public.leads (tenant_id, contact_id, source_conversation_id)
  values ('11111111-1111-4111-8111-111111111111', (select contact_id from public.leads where source_conversation_id = 'conv_recv_2'), 'conv_recv_2')$$,
  '23505', null, 'leads is unique on tenant and source conversation');
select is(public.lead_upsert_for_conversation_service('11111111-1111-4111-8111-111111111111', 'conv_recv_3', null, '{"name":"No Number"}'), null,
  'no number, no job');
insert into ids select 'l3', public.lead_upsert_for_conversation_service('11111111-1111-4111-8111-111111111111', 'conv_recv_4', null, '{"callback_e164":"+15550180004"}');
select is((select c.phone_e164 from public.contacts c join public.leads l on l.contact_id = c.id where l.id = (select v from ids where k = 'l3')), '+15550180004',
  'a withheld caller is found by the callback number');

-- ------------------------------------------------------------ intents
select is(public.callback_request_service('11111111-1111-4111-8111-111111111111', 'conv_recv_5', 'Wants a quote', null, '+15550180005'), true, 'a callback request is new');
select is(public.callback_request_service('11111111-1111-4111-8111-111111111111', 'conv_recv_5', null, 'After 3 pm', '+15550180005'), false, 'asking again is not new');
select is((select reason || '|' || best_time from public.conversation_intents where tenant_id = '11111111-1111-4111-8111-111111111111' and provider_conversation_id = 'conv_recv_5' and kind = 'callback'),
  'Wants a quote|After 3 pm', 'one callback row; the second call filled what was missing');
select is((select count(*)::int from public.leads where tenant_id = '11111111-1111-4111-8111-111111111111' and source_conversation_id = 'conv_recv_5'), 1,
  'a callback with a number has a job to land on');
select is(public.urgent_intent_service('11111111-1111-4111-8111-111111111111', 'conv_recv_6', 'gas_smell'), true, 'an urgent intent is new');
select is(public.urgent_intent_service('11111111-1111-4111-8111-111111111111', 'conv_recv_6', 'gas_smell'), false, 'the same reason twice is one row');
select throws_ok($$select public.urgent_intent_service('11111111-1111-4111-8111-111111111111', 'conv_recv_6', 'because')$$, '22023', 'invalid_intent', 'an unknown reason is invalid');
select is(public.link_conversation_artifacts_service('11111111-1111-4111-8111-111111111111', '99999999-9999-4999-8999-999999999999'), false,
  'linking an unknown call does nothing');

-- ------------------------------------------------------------ tenant B sees none of tenant A
set local role authenticated;
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-000000000b01","role":"authenticated"}';
select is((select count(*)::int from public.knowledge_versions), 0, 'tenant B reads 0 of tenant A knowledge versions');
select is((select count(*)::int from public.knowledge_translations), 0, 'tenant B reads 0 of tenant A translations');
select is((select count(*)::int from public.pricing_rules), 0, 'tenant B reads 0 of tenant A prices');
select is((select count(*)::int from public.tool_calls), 0, 'tenant B reads 0 of tenant A tool calls');
select is((select count(*)::int from public.conversation_intents), 0, 'tenant B reads 0 of tenant A intents');
select throws_ok($$select public.pricing_rule_save('11111111-1111-4111-8111-111111111111',
  '{"service_key":"x","label":"x","unit":"job","min_cents":1,"max_cents":2,"valid_from":"2026-01-01"}')$$, '42501', 'not_allowed',
  'tenant B cannot write tenant A prices');
select throws_ok($$truncate public.tool_calls$$, '42501', null, 'authenticated cannot TRUNCATE tool_calls');
reset role;

select * from finish();
rollback;
