-- P51 connect an agent and a number (migration 20261215050000): service-only function, refusals, one agent per business, a draft
-- row keeps its id, an active agent is never replaced, number and provider-agent ownership, hash only, audit with ids only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(45);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000051a1', 'owner-a-p51@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000051a2', 'manager-a-p51@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000051b1', 'owner-b-p51@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('11111111-1111-4111-8111-111111111151', 'p51-alpha', 'P51 Alpha (synthetic)', 'active', 'America/New_York'),
  ('22222222-2222-4222-8222-222222222251', 'p51-bravo', 'P51 Bravo (synthetic)', 'active', 'America/Chicago'),
  ('33333333-3333-4333-8333-333333333351', 'p51-charlie', 'P51 Charlie (synthetic)', 'active', 'America/Denver'),
  ('44444444-4444-4444-8444-444444444451', 'p51-delta', 'P51 Delta (synthetic)', 'active', 'America/Denver');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('11111111-1111-4111-8111-111111111151', 'a0000000-0000-4000-8000-0000000051a1', 'owner', true),
  ('11111111-1111-4111-8111-111111111151', 'a0000000-0000-4000-8000-0000000051a2', 'manager', true),
  ('22222222-2222-4222-8222-222222222251', 'b0000000-0000-4000-8000-0000000051b1', 'owner', true);
-- A: a draft placeholder (the demo seed's shape). B: already active, with a number. C: a draft. D: nothing.
insert into public.agents (id, tenant_id, provider_project_id, provider_agent_id, name, status) values
  ('aaaaaaaa-0000-4000-8000-000000005101', '11111111-1111-4111-8111-111111111151', 'proj_placeholder', 'agent_placeholder_a', 'p51-alpha', 'draft'),
  ('bbbbbbbb-0000-4000-8000-000000005101', '22222222-2222-4222-8222-222222222251', 'proj_real_b', 'agent_p51_b', 'p51-bravo', 'active'),
  ('cccccccc-0000-4000-8000-000000005101', '33333333-3333-4333-8333-333333333351', 'proj_placeholder_c', 'agent_placeholder_c', 'p51-charlie', 'draft');
insert into public.phone_numbers (tenant_id, public_number, forwarding_did, agent_id) values
  ('22222222-2222-4222-8222-222222222251', '+15555105001', '+15555105002', 'bbbbbbbb-0000-4000-8000-000000005101'),
  ('11111111-1111-4111-8111-111111111151', '+15555105003', null, null);

-- ------------------------------------------------------------ grants and shape
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'agent_connect_service'
           and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('public', p.oid, 'execute'))), 0,
  'not executable by public, anon or members');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'agent_connect_service'
           and has_function_privilege('service_role', p.oid, 'execute') and p.prosecdef and p.proconfig @> array['search_path=""']), 1,
  'the service role runs it; security definer with an empty search_path');
select has_column('public', 'phone_numbers', 'agent_id', 'phone_numbers has an agent link');
select has_column('public', 'agents', 'provider_project_name', 'agents keep the project name');
select col_is_null('public', 'phone_numbers', 'public_number', 'our line may exist before the business saves its own number');
select is((select count(*)::int from pg_constraint where conname = 'phone_numbers_agent_fk' and contype = 'f' and array_length(conkey, 1) = 2), 1, 'the link is a composite foreign key on (tenant_id, agent_id)');

-- ------------------------------------------------------------ refused: owner, manager, other tenant, anon
set local role authenticated;
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000051a1","role":"authenticated"}';
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null)$$,
  '42501', null, 'an owner cannot connect');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000051a2","role":"authenticated"}';
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null)$$,
  '42501', null, 'a manager cannot');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000051b1","role":"authenticated"}';
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null)$$,
  '42501', null, 'an owner of another business cannot');
reset role;
set local role anon;
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null)$$,
  '42501', null, 'anon cannot');
reset role;
select is((select status::text from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000005101'), 'draft', 'every refused call changed nothing');

-- ------------------------------------------------------------ the service role: validation first
set local role service_role;
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '5555105010', repeat('a', 64), null)$$,
  '22023', 'invalid_number', 'a number that is not E.164 is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', 'not-a-hash', null)$$,
  '22023', 'invalid_hash', 'a secret that is not a sha256 hex is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', null, null)$$,
  '22023', 'invalid_hash', 'a draft cannot be activated without a secret hash');
select throws_ok($$select public.agent_connect_service('99999999-9999-4999-8999-999999999999', 'aaaaaaaa-0000-4000-8000-000000005199', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null)$$,
  'P0002', 'not_found', 'an unknown business is refused');

-- ------------------------------------------------------------ refusals that must change nothing
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_p51_b', '+15555105010', repeat('a', 64), null)$$,
  '22023', 'agent_taken', 'a provider agent another business holds is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105001', repeat('a', 64), null)$$,
  '22023', 'number_unavailable', 'another business''s public number is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105002', repeat('a', 64), null)$$,
  '22023', 'number_unavailable', 'another business''s line is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105003', repeat('a', 64), null)$$,
  '22023', 'number_unavailable', 'the business''s own public number is never its line (a forwarding loop)');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'dddddddd-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null)$$,
  '22023', 'agent_conflict', 'one agent per business: another id is refused while the business has a row');
select throws_ok($$select public.agent_connect_service('44444444-4444-4444-8444-444444444451', 'bbbbbbbb-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null)$$,
  '22023', 'agent_conflict', 'another business''s agent id is refused');
select throws_ok($$select public.agent_connect_service('22222222-2222-4222-8222-222222222251', 'bbbbbbbb-0000-4000-8000-000000005101', 'proj_other', 'main', 'agent_other', '+15555105010', repeat('b', 64), null)$$,
  '55000', 'already_active', 'an active agent is never replaced (other provider ids, or a new secret)');
select is((select provider_agent_id from public.agents where id = 'bbbbbbbb-0000-4000-8000-000000005101'), 'agent_p51_b', 'the active agent kept its provider ids');
select is((select count(*)::int from public.agents where tenant_id = '11111111-1111-4111-8111-111111111151' and status = 'draft' and provider_agent_id = 'agent_placeholder_a'), 1, 'the draft is untouched after every refusal');
select is((select count(*)::int from public.phone_numbers where agent_id is not null and tenant_id = '11111111-1111-4111-8111-111111111151'), 0, 'and no number was linked');

-- ------------------------------------------------------------ connect A: the draft keeps its id and becomes active
create temp table answer (r jsonb);
grant all on answer to public;
insert into answer select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_a', '+15555105010', repeat('a', 64), null);
select is((select r->>'state' from answer), 'connected', 'connected');
select is((select (status::text || '|' || provider_agent_id || '|' || provider_project_id || '|' || provider_project_name) from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000005101'),
  'active|agent_phonic_a|proj_id_9f2c|main', 'the same row, now active with the provider ids, the project id and its name');
select is((select count(*)::int from public.agents where tenant_id = '11111111-1111-4111-8111-111111111151'), 1, 'still one agent');
select is((select forwarding_did || '|' || public_number from public.phone_numbers where agent_id = 'aaaaaaaa-0000-4000-8000-000000005101'), '+15555105010|+15555105003', 'the business''s unlinked number row was adopted: our line set, its public number kept');
select is((select count(*)::int from public.phone_numbers where tenant_id = '11111111-1111-4111-8111-111111111151'), 1, 'no second row');
select is((select count(*)::int from public.tool_credentials where agent_id = 'aaaaaaaa-0000-4000-8000-000000005101' and not revoked and secret_hash = repeat('a', 64)), 1, 'one live credential holding the hash');
select is((select metadata from public.audit_log where tenant_id = '11111111-1111-4111-8111-111111111151' and action = 'agent.connected')
          - 'agent_id' - 'phone_number_id' - 'credential_id', '{}'::jsonb, 'the audit row holds the three ids and nothing else');
select is((select count(*)::int from public.audit_log where tenant_id = '11111111-1111-4111-8111-111111111151' and (metadata::text like '%' || repeat('a', 64) || '%' or metadata::text like '%5555105010%')), 0, 'no hash and no number in any audit row');

-- ------------------------------------------------------------ change the number of the connected agent
truncate answer;
insert into answer select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_a', '+15555105011', null, null);
select is((select r->>'state' from answer), 'number_changed', 'number_changed');
select is((select forwarding_did from public.phone_numbers where agent_id = 'aaaaaaaa-0000-4000-8000-000000005101'), '+15555105011', 'the line moved');
select is((select count(*)::int from public.tool_credentials where agent_id = 'aaaaaaaa-0000-4000-8000-000000005101' and not revoked), 1, 'the secret was not rotated');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_a', '+15555105002', null, null)$$,
  '22023', 'number_unavailable', 'a change to a number another business holds is refused');
select is((select forwarding_did from public.phone_numbers where agent_id = 'aaaaaaaa-0000-4000-8000-000000005101'), '+15555105011', 'and the line stayed');

-- ------------------------------------------------------------ business with no row at all (D): the row is inserted with the given id; with no number row, one is made
truncate answer;
insert into answer select public.agent_connect_service('44444444-4444-4444-8444-444444444451', 'dddddddd-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_d', '+15555105020', repeat('d', 64), 'a0000000-0000-4000-8000-0000000051a1');
select is((select status::text || '|' || name from public.agents where id = 'dddddddd-0000-4000-8000-000000005101'), 'active|receptionist', 'a business with no row gets one with the given id');
select is((select count(*)::int from public.phone_numbers where tenant_id = '44444444-4444-4444-8444-444444444451' and public_number is null and forwarding_did = '+15555105020' and agent_id = 'dddddddd-0000-4000-8000-000000005101'), 1, 'and a line row with no public number yet');
select is((select actor_kind from public.audit_log where tenant_id = '44444444-4444-4444-8444-444444444451' and action = 'agent.connected'), 'platform_admin', 'the audit row names the admin as actor');

-- ------------------------------------------------------------ rotating again on a draft after a crash: new hash revokes the old
truncate answer;
insert into answer select public.agent_connect_service('33333333-3333-4333-8333-333333333351', 'cccccccc-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_c', '+15555105030', repeat('c', 64), null);
select is((select count(*)::int from public.agents where tenant_id = '33333333-3333-4333-8333-333333333351' and status = 'active'), 1, 'C connected too');
select throws_ok($$select public.agent_connect_service('33333333-3333-4333-8333-333333333351', 'cccccccc-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_c', '+15555105030', repeat('e', 64), null)$$,
  '55000', 'already_active', 'a second connect with a new secret on an active agent is refused');
select is((select count(*)::int from public.tool_credentials where tenant_id = '33333333-3333-4333-8333-333333333351' and not revoked), 1, 'still exactly one live credential');
select is((select count(*)::int from public.agents where provider = 'phonic' and tenant_id in ('11111111-1111-4111-8111-111111111151', '33333333-3333-4333-8333-333333333351', '44444444-4444-4444-8444-444444444451') and status = 'active'), 3, 'one active agent per connected business');
reset role;

select * from finish();
rollback;
