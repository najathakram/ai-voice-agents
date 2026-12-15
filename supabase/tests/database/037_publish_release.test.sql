-- P50 publish and roll back (migration 20261215040000): the two service-only functions, the per-agent lease fence, one published
-- release per agent through publish and roll back, tenant checks, audit rows with ids only. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(63);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000036a1', 'owner-a-p50@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000036a2', 'manager-a-p50@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000036a3', 'staff-a-p50@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000036b1', 'owner-b-p50@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111136', 'p50-alpha', 'P50 Alpha (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-222222222236', 'p50-bravo', 'P50 Bravo (synthetic)', 'active', 'America/Chicago');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111136', 'a0000000-0000-4000-8000-0000000036a1', 'owner', true),
  ('11111111-1111-4111-8111-111111111136', 'a0000000-0000-4000-8000-0000000036a2', 'manager', true),
  ('11111111-1111-4111-8111-111111111136', 'a0000000-0000-4000-8000-0000000036a3', 'staff', true),
  ('22222222-2222-4222-8222-222222222236', 'b0000000-0000-4000-8000-0000000036b1', 'owner', true);
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name) values
  ('aaaaaaaa-0000-4000-8000-000000003601', '11111111-1111-4111-8111-111111111136', 'proj_p50_a', 'agent_p50_a', 'p50-alpha'),
  ('bbbbbbbb-0000-4000-8000-000000003601', '22222222-2222-4222-8222-222222222236', 'proj_p50_b', 'agent_p50_b', 'p50-bravo');
insert into public.knowledge_versions (id, tenant_id, version, status, content, published_at) values
  ('e1000000-0000-4000-8000-000000003601', '11111111-1111-4111-8111-111111111136', 1, 'published', '{}', now()),
  ('e2000000-0000-4000-8000-000000003601', '22222222-2222-4222-8222-222222222236', 1, 'published', '{}', now());
-- r1 and r2 approved, r3 a draft (all of A); rb belongs to B.
insert into public.agent_releases (id, tenant_id, agent_id, knowledge_version_id, status, config, fixed_lines_sha256, fixed_lines, spanish_coverage, approved_at) values
  ('f1000000-0000-4000-8000-000000003601', '11111111-1111-4111-8111-111111111136', 'aaaaaaaa-0000-4000-8000-000000003601', 'e1000000-0000-4000-8000-000000003601', 'approved', '{}', repeat('a', 64), '{}', '{}', now()),
  ('f2000000-0000-4000-8000-000000003601', '11111111-1111-4111-8111-111111111136', 'aaaaaaaa-0000-4000-8000-000000003601', 'e1000000-0000-4000-8000-000000003601', 'approved', '{}', repeat('a', 64), '{}', '{}', now()),
  ('f3000000-0000-4000-8000-000000003601', '11111111-1111-4111-8111-111111111136', 'aaaaaaaa-0000-4000-8000-000000003601', 'e1000000-0000-4000-8000-000000003601', 'draft', '{}', repeat('a', 64), '{}', '{}', null),
  ('fb000000-0000-4000-8000-000000003601', '22222222-2222-4222-8222-222222222236', 'bbbbbbbb-0000-4000-8000-000000003601', 'e2000000-0000-4000-8000-000000003601', 'approved', '{}', repeat('a', 64), '{}', '{}', now());

-- ------------------------------------------------------------ grants
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('agent_release_publish_begin_service', 'agent_release_mark_published_service', 'agent_release_publish_failed_service', 'tool_knowledge_service')
             and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
                  or has_function_privilege('public', p.oid, 'execute'))), 0,
  'none of the four functions is executable by public, anon or members');
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('agent_release_publish_begin_service', 'agent_release_mark_published_service', 'agent_release_publish_failed_service', 'tool_knowledge_service')
             and has_function_privilege('service_role', p.oid, 'execute')), 4, 'the service role can run all four');
select is((select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('agent_release_publish_begin_service', 'agent_release_mark_published_service', 'agent_release_publish_failed_service', 'tool_knowledge_service')
             and p.prosecdef and p.proconfig @> array['search_path=""']), 4, 'all four are security definer with an empty search_path');

-- ------------------------------------------------------------ owner, manager, staff, other tenant and anon are refused
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000036a1","role":"authenticated"}';
select throws_ok($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', gen_random_uuid(), null)$$,
  '42501', null, 'an owner cannot call the mark function');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000036a2","role":"authenticated"}';
select throws_ok($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', gen_random_uuid(), null)$$,
  '42501', null, 'a manager cannot');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000036a3","role":"authenticated"}';
select throws_ok($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', gen_random_uuid(), null)$$,
  '42501', null, 'staff cannot');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000036b1","role":"authenticated"}';
select throws_ok($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', gen_random_uuid(), null)$$,
  '42501', null, 'an owner of another business cannot');
select throws_ok($$select public.agent_release_publish_failed_service('22222222-2222-4222-8222-222222222236', 'fb000000-0000-4000-8000-000000003601', 'push_failed', null)$$,
  '42501', null, 'a member cannot record a failed attempt');
reset role;
set local role anon;
select throws_ok($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', gen_random_uuid(), null)$$,
  '42501', null, 'anon cannot');
reset role;
select is((select count(*)::int from public.agent_releases where status = 'published' and tenant_id in ('11111111-1111-4111-8111-111111111136', '22222222-2222-4222-8222-222222222236')), 0, 'every refused call changed nothing');

-- ------------------------------------------------------------ the service role: the lease fence
create temp table lease (token uuid);
grant all on lease to public;
set local role service_role;
insert into lease select public.job_lease_acquire_service('agent-publish:aaaaaaaa-0000-4000-8000-000000003601', 60);
select isnt((select token from lease), null, 'the publisher takes the per-agent lease');
select is(public.job_lease_acquire_service('agent-publish:aaaaaaaa-0000-4000-8000-000000003601', 60), null, 'a second publisher gets no lease');
select throws_ok($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', null, null)$$,
  '55P03', 'lease_lost', 'no lease: refused');
select throws_ok($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', gen_random_uuid(), null)$$,
  '55P03', 'lease_lost', 'someone else''s lease: refused');
select throws_ok(format($$select public.agent_release_mark_published_service('22222222-2222-4222-8222-222222222236', 'f1000000-0000-4000-8000-000000003601', %L, null)$$, (select token from lease)),
  'P0002', 'not_found', 'another business''s id with this release: not found');
select throws_ok(format($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'fb000000-0000-4000-8000-000000003601', %L, null)$$, (select token from lease)),
  'P0002', 'not_found', 'this business''s id with another business''s release: not found');
select throws_ok(format($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f3000000-0000-4000-8000-000000003601', %L, null)$$, (select token from lease)),
  '55000', 'not_publishable', 'a draft cannot be published');

-- ------------------------------------------------------------ publish, supersede, roll back
select is(public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', (select token from lease), null), 1,
  'the first publish is version 1');
select is(public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', (select token from lease), null), 2,
  'the second is version 2');
reset role;
select is((select status from public.agent_releases where id = 'f1000000-0000-4000-8000-000000003601'), 'superseded', 'the first is now superseded');
select is((select count(*)::int from public.agent_releases where agent_id = 'aaaaaaaa-0000-4000-8000-000000003601' and status = 'published'), 1, 'one published');
set local role service_role;
select is(public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', (select token from lease), null), 3,
  'rolling back to the superseded release is version 3');
reset role;
select is((select status from public.agent_releases where id = 'f2000000-0000-4000-8000-000000003601'), 'superseded', 'the newer one is superseded by the roll back');
select is((select status from public.agent_releases where id = 'f1000000-0000-4000-8000-000000003601'), 'published', 'the older one is live again');
select is((select published_version from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000003601'), 3, 'agents.published_version follows');
select is((select published_version from public.agents where id = 'bbbbbbbb-0000-4000-8000-000000003601'), null, 'the other business''s agent is untouched');
select is((select status from public.agent_releases where id = 'fb000000-0000-4000-8000-000000003601'), 'approved', 'and so is its release');
set local role service_role;
select is(public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f1000000-0000-4000-8000-000000003601', (select token from lease), null), 3,
  'marking the live release again changes nothing (a retry after a crash)');
reset role;
select is((select count(*)::int from public.audit_log where resource_id = 'f1000000-0000-4000-8000-000000003601' and action = 'agent_release.published'), 2,
  'two audit rows for it (publish and roll back), none for the retry');
select is((select array_agg(k order by k) from public.audit_log a, jsonb_object_keys(a.metadata) k
           where a.resource_id = 'f2000000-0000-4000-8000-000000003601' and a.action = 'agent_release.published'),
  array['agent_id', 'from_status', 'version'], 'the audit row holds ids and counters only');

-- ------------------------------------------------------------ an expired lease is refused
update public.job_leases set until = now() - interval '1 second' where name = 'agent-publish:aaaaaaaa-0000-4000-8000-000000003601';
set local role service_role;
select throws_ok(format($$select public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', %L, null)$$, (select token from lease)),
  '55P03', 'lease_lost', 'an expired lease is refused, nothing is written');
reset role;
select is((select status from public.agent_releases where id = 'f2000000-0000-4000-8000-000000003601'), 'superseded', 'the release kept its status');

-- ------------------------------------------------------------ the failed attempt: an audit row, no status change
set local role service_role;
select is(public.agent_release_publish_failed_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', 'mismatch', null), true, 'a failed attempt is recorded');
select throws_ok($$select public.agent_release_publish_failed_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', 'Bad Reason!', null)$$,
  '22023', 'invalid_reason', 'a free-text reason is refused');
select throws_ok($$select public.agent_release_publish_failed_service('22222222-2222-4222-8222-222222222236', 'f2000000-0000-4000-8000-000000003601', 'mismatch', null)$$,
  'P0002', 'not_found', 'another business''s id: not found');
reset role;
select is((select status from public.agent_releases where id = 'f2000000-0000-4000-8000-000000003601'), 'superseded', 'the failed attempt changed no status');
select is((select metadata from public.audit_log where action = 'agent_release.publish_failed' and resource_id = 'f2000000-0000-4000-8000-000000003601'),
  '{"agent_id":"aaaaaaaa-0000-4000-8000-000000003601","reason":"mismatch"}'::jsonb, 'its audit row holds the agent id and the reason code only');

-- ------------------------------------------------------------ the durable marker and the actor
update public.job_leases set until = now() + interval '60 seconds' where name = 'agent-publish:aaaaaaaa-0000-4000-8000-000000003601';
set local role service_role;
select throws_ok(format($$select public.agent_release_publish_begin_service('11111111-1111-4111-8111-111111111136', 'f3000000-0000-4000-8000-000000003601', %L, null)$$, (select token from lease)),
  '55000', 'not_publishable', 'the marker is not saved for a draft');
select throws_ok(format($$select public.agent_release_publish_begin_service('22222222-2222-4222-8222-222222222236', 'f2000000-0000-4000-8000-000000003601', %L, null)$$, (select token from lease)),
  'P0002', 'not_found', 'the marker is not saved with another business''s id');
select throws_ok($$select public.agent_release_publish_begin_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', gen_random_uuid(), null)$$,
  '55P03', 'lease_lost', 'the marker needs the live lease');
select throws_ok(format($$select public.agent_release_publish_begin_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', %L, 'a0000000-0000-4000-8000-0000000036a2')$$, (select token from lease)),
  '42501', 'not_allowed', 'a manager cannot be the actor');
select throws_ok(format($$select public.agent_release_publish_begin_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', %L, 'b0000000-0000-4000-8000-0000000036b1')$$, (select token from lease)),
  '42501', 'not_allowed', 'another business''s owner cannot be the actor');
select is(public.agent_release_publish_begin_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', (select token from lease), 'a0000000-0000-4000-8000-0000000036a1'), true,
  'the owner starts an update (a roll back to the superseded release)');
reset role;
select is((select publishing_release_id from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000003601'), 'f2000000-0000-4000-8000-000000003601'::uuid, 'the marker is saved');
set local role service_role;
select is(public.agent_release_publish_failed_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', 'push_unavailable', 'a0000000-0000-4000-8000-0000000036a1'), true, 'a failed push is recorded');
reset role;
select is((select publishing_release_id from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000003601'), 'f2000000-0000-4000-8000-000000003601'::uuid, 'a failed push leaves the marker set');
select is((select count(*)::int from public.agent_releases where agent_id = 'aaaaaaaa-0000-4000-8000-000000003601' and status = 'published'), 1, 'and the old release stays the one published');
set local role service_role;
select is(public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f2000000-0000-4000-8000-000000003601', (select token from lease), 'a0000000-0000-4000-8000-0000000036a1'), 4,
  'finishing the update publishes it');
reset role;
select is((select publishing_release_id from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000003601'), null, 'only the mark clears the marker');
select is((select count(*)::int from public.audit_log where resource_id = 'f2000000-0000-4000-8000-000000003601' and action = 'agent_release.published' and actor_user_id = 'a0000000-0000-4000-8000-0000000036a1' and actor_kind = 'user'), 1,
  'the audit row says which owner published');

-- ------------------------------------------------------------ the facts a call is answered from
-- e3 is an older, archived version; f4 is a release made from it.
insert into public.knowledge_versions (id, tenant_id, version, status, content, published_at) values
  ('e3000000-0000-4000-8000-000000003601', '11111111-1111-4111-8111-111111111136', 2, 'archived', '{"which":"old"}', now());
update public.knowledge_versions set content = '{"which":"new"}' where id = 'e1000000-0000-4000-8000-000000003601';
insert into public.agent_releases (id, tenant_id, agent_id, knowledge_version_id, status, config, fixed_lines_sha256, fixed_lines, spanish_coverage, approved_at) values
  ('f4000000-0000-4000-8000-000000003601', '11111111-1111-4111-8111-111111111136', 'aaaaaaaa-0000-4000-8000-000000003601', 'e3000000-0000-4000-8000-000000003601', 'approved', '{}', repeat('a', 64), '{}', '{}', now());
set local role service_role;
select is((select content->>'which' from public.tool_knowledge_service('11111111-1111-4111-8111-111111111136', 'aaaaaaaa-0000-4000-8000-000000003601')), 'new',
  'with a published release, calls get the facts that release was made from (e1), whatever else is published');
select is(public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f4000000-0000-4000-8000-000000003601', (select token from lease), null), 5, 'a release made from the older version is published');
select is((select content->>'which' from public.tool_knowledge_service('11111111-1111-4111-8111-111111111136', 'aaaaaaaa-0000-4000-8000-000000003601')), 'old',
  'calls now get that older version, even though a newer one is the published knowledge row');
select is((select count(*)::int from public.tool_knowledge_service('11111111-1111-4111-8111-111111111136', 'aaaaaaaa-0000-4000-8000-000000003601')), 1, 'exactly one row');
select is((select count(*)::int from public.tool_knowledge_service('11111111-1111-4111-8111-111111111136', 'bbbbbbbb-0000-4000-8000-000000003601')), 1,
  'an agent with no published release gets its business''s published knowledge row');
select is((select count(*)::int from public.tool_knowledge_service('22222222-2222-4222-8222-222222222236', 'aaaaaaaa-0000-4000-8000-000000003601')), 1,
  'another business''s id with this agent gets that business''s own facts, never this one''s');
select is((select content->>'which' from public.tool_knowledge_service('22222222-2222-4222-8222-222222222236', 'aaaaaaaa-0000-4000-8000-000000003601')), null,
  'and those are not this business''s facts');
reset role;

-- ------------------------------------------------------------ sending the published release again (roll back after an unfinished publish)
set local role service_role;
select is(public.agent_release_publish_begin_service('11111111-1111-4111-8111-111111111136', 'f4000000-0000-4000-8000-000000003601', (select token from lease), 'a0000000-0000-4000-8000-0000000036a1'), true,
  'the marker can point at the release that is still published');
reset role;
select is((select publishing_release_id from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000003601'), 'f4000000-0000-4000-8000-000000003601'::uuid, 'and it is saved');
set local role service_role;
select is(public.agent_release_mark_published_service('11111111-1111-4111-8111-111111111136', 'f4000000-0000-4000-8000-000000003601', (select token from lease), 'a0000000-0000-4000-8000-0000000036a1'), 5,
  'marking the published release again keeps its version');
reset role;
select is((select publishing_release_id from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000003601'), null, 'and clears the marker');
select is((select count(*)::int from public.audit_log where resource_id = 'f4000000-0000-4000-8000-000000003601' and action = 'agent_release.resend_finished'), 1,
  'a finished resend writes one audit row (P51 migration 20261215050000)');
select is((select array_agg(k order by k) from public.audit_log a, jsonb_object_keys(a.metadata) k
           where a.resource_id = 'f4000000-0000-4000-8000-000000003601' and a.action = 'agent_release.resend_finished'),
  array['agent_id', 'version'], 'and it holds ids and the version only');

select * from finish();
rollback;
