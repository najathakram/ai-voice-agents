-- P51 connect an agent and a number (migration 20261215050000): service-only function, refusals, one agent per business, a draft
-- row keeps its id, an active agent is never replaced, number and provider-agent ownership, hash only, audit with ids only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(63);

insert into auth.users (id, email, aud, role, raw_user_meta_data) values
  ('a0000000-0000-4000-8000-0000000051a1', 'owner-a-p51@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('a0000000-0000-4000-8000-0000000051a2', 'manager-a-p51@synthetic.test', 'authenticated', 'authenticated', '{}'),
  ('b0000000-0000-4000-8000-0000000051b1', 'owner-b-p51@synthetic.test', 'authenticated', 'authenticated', '{}');
insert into public.tenants (id, slug, name, status, timezone) values
  ('55555555-5555-4555-8555-555555555551', 'p51-echo', 'P51 Echo (synthetic)', 'active', 'America/Denver'),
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
  ('11111111-1111-4111-8111-111111111151', '+15555105003', null, null),
  ('55555555-5555-4555-8555-555555555551', '+15555105040', '+15555105041', null);

-- A live per-business lease for each (the connect step holds one; the functions check it, as the publish ones do).
create temp table leases (t uuid primary key, tok uuid not null);
grant all on leases to public;
insert into leases select t, gen_random_uuid() from (values
  ('11111111-1111-4111-8111-111111111151'::uuid), ('22222222-2222-4222-8222-222222222251'), ('33333333-3333-4333-8333-333333333351'), ('44444444-4444-4444-8444-444444444451'), ('55555555-5555-4555-8555-555555555551')) v(t);
insert into public.job_leases (name, token, until) select 'agent-connect:' || t::text, tok, now() + interval '10 minutes' from leases;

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
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '42501', null, 'an owner cannot connect');
set local request.jwt.claims = '{"sub":"a0000000-0000-4000-8000-0000000051a2","role":"authenticated"}';
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '42501', null, 'a manager cannot');
set local request.jwt.claims = '{"sub":"b0000000-0000-4000-8000-0000000051b1","role":"authenticated"}';
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '42501', null, 'an owner of another business cannot');
reset role;
set local role anon;
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '42501', null, 'anon cannot');
reset role;
select is((select status::text from public.agents where id = 'aaaaaaaa-0000-4000-8000-000000005101'), 'draft', 'every refused call changed nothing');

-- ------------------------------------------------------------ the service role: validation first
set local role service_role;
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '5555105010', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'invalid_number', 'a number that is not E.164 is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', 'not-a-hash', null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'invalid_hash', 'a secret that is not a sha256 hex is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', null, null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'invalid_hash', 'a draft cannot be activated without a secret hash');
select throws_ok($$select public.agent_connect_service('99999999-9999-4999-8999-999999999999', 'aaaaaaaa-0000-4000-8000-000000005199', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '99999999-9999-4999-8999-999999999999'))$$,
  'P0002', 'not_found', 'an unknown business is refused');

-- ------------------------------------------------------------ refusals that must change nothing
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_p51_b', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'agent_taken', 'a provider agent another business holds is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105001', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'number_unavailable', 'another business''s public number is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105002', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'number_unavailable', 'another business''s line is refused');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105003', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'number_unavailable', 'the business''s own public number is never its line (a forwarding loop)');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'dddddddd-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'agent_conflict', 'one agent per business: another id is refused while the business has a row');
select throws_ok($$select public.agent_connect_service('44444444-4444-4444-8444-444444444451', 'bbbbbbbb-0000-4000-8000-000000005101', 'proj_x', 'main', 'agent_x', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '44444444-4444-4444-8444-444444444451'))$$,
  '22023', 'agent_conflict', 'another business''s agent id is refused');
select throws_ok($$select public.agent_connect_service('22222222-2222-4222-8222-222222222251', 'bbbbbbbb-0000-4000-8000-000000005101', 'proj_other', 'main', 'agent_other', '+15555105010', repeat('b', 64), null, (select tok from leases where t = '22222222-2222-4222-8222-222222222251'))$$,
  '55000', 'already_active', 'an active agent is never replaced (other provider ids)');
select is((select provider_agent_id from public.agents where id = 'bbbbbbbb-0000-4000-8000-000000005101'), 'agent_p51_b', 'the active agent kept its provider ids');
select is((select count(*)::int from public.agents where tenant_id = '11111111-1111-4111-8111-111111111151' and status = 'draft' and provider_agent_id = 'agent_placeholder_a'), 1, 'the draft is untouched after every refusal');
select is((select count(*)::int from public.phone_numbers where agent_id is not null and tenant_id = '11111111-1111-4111-8111-111111111151'), 0, 'and no number was linked');

-- ------------------------------------------------------------ connect A: the draft keeps its id and becomes active
create temp table answer (r jsonb);
grant all on answer to public;
insert into answer select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_a', '+15555105010', repeat('a', 64), null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'));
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
insert into answer select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_a', '+15555105011', null, null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'));
select is((select r->>'state' from answer), 'number_changed', 'number_changed');
select is((select forwarding_did from public.phone_numbers where agent_id = 'aaaaaaaa-0000-4000-8000-000000005101'), '+15555105011', 'the line moved');
select is((select count(*)::int from public.tool_credentials where agent_id = 'aaaaaaaa-0000-4000-8000-000000005101' and not revoked), 1, 'the secret was not rotated');
select throws_ok($$select public.agent_connect_service('11111111-1111-4111-8111-111111111151', 'aaaaaaaa-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_a', '+15555105002', null, null, (select tok from leases where t = '11111111-1111-4111-8111-111111111151'))$$,
  '22023', 'number_unavailable', 'a change to a number another business holds is refused');
select is((select forwarding_did from public.phone_numbers where agent_id = 'aaaaaaaa-0000-4000-8000-000000005101'), '+15555105011', 'and the line stayed');

-- ------------------------------------------------------------ business with no row at all (D): the row is inserted with the given id; with no number row, one is made
truncate answer;
insert into answer select public.agent_connect_service('44444444-4444-4444-8444-444444444451', 'dddddddd-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_d', '+15555105020', repeat('d', 64), 'a0000000-0000-4000-8000-0000000051a1', (select tok from leases where t = '44444444-4444-4444-8444-444444444451'));
select is((select status::text || '|' || name from public.agents where id = 'dddddddd-0000-4000-8000-000000005101'), 'active|receptionist', 'a business with no row gets one with the given id');
select is((select count(*)::int from public.phone_numbers where tenant_id = '44444444-4444-4444-8444-444444444451' and public_number is null and forwarding_did = '+15555105020' and agent_id = 'dddddddd-0000-4000-8000-000000005101'), 1, 'and a line row with no public number yet');
select is((select actor_kind from public.audit_log where tenant_id = '44444444-4444-4444-8444-444444444451' and action = 'agent.connected'), 'platform_admin', 'the audit row names the admin as actor');

-- ------------------------------------------------------------ rotating again on a draft after a crash: new hash revokes the old
truncate answer;
insert into answer select public.agent_connect_service('33333333-3333-4333-8333-333333333351', 'cccccccc-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_c', '+15555105030', repeat('c', 64), null, (select tok from leases where t = '33333333-3333-4333-8333-333333333351'));
select is((select count(*)::int from public.agents where tenant_id = '33333333-3333-4333-8333-333333333351' and status = 'active'), 1, 'C connected too');
select is((select count(*)::int from public.tool_credentials where tenant_id = '33333333-3333-4333-8333-333333333351' and not revoked), 1, 'one live credential');
select is((select count(*)::int from public.agents where provider = 'phonic' and tenant_id in ('11111111-1111-4111-8111-111111111151', '33333333-3333-4333-8333-333333333351', '44444444-4444-4444-8444-444444444451') and status = 'active'), 3, 'one active agent per connected business');
reset role;

-- ------------------------------------------------------------ repair: an active agent, a new secret, the old one revoked
reset role;
set local role service_role;
truncate answer;
insert into answer select public.agent_connect_service('33333333-3333-4333-8333-333333333351', 'cccccccc-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_c', '+15555105030', repeat('e', 64), null, (select tok from leases where t = '33333333-3333-4333-8333-333333333351'));
select is((select r->>'state' from answer), 'repaired', 'a new secret on an active agent is a repair');
select is((select string_agg(secret_hash || ':' || revoked::text, ',' order by seq) from public.tool_credentials where tenant_id = '33333333-3333-4333-8333-333333333351'),
  repeat('c', 64) || ':true,' || repeat('e', 64) || ':false', 'the old secret is revoked and the new one is the live one');
select is((select count(*)::int from public.audit_log where tenant_id = '33333333-3333-4333-8333-333333333351' and action = 'agent.repaired' and metadata::text not like '%' || repeat('e', 64) || '%'), 1, 'audited as a repair, no hash in it');
select is((select count(*)::int from public.agents where tenant_id = '33333333-3333-4333-8333-333333333351' and status = 'active' and provider_agent_id = 'agent_phonic_c'), 1, 'the agent row is untouched');

-- ------------------------------------------------------------ revoke first: nothing is live until the last step
select public.agent_connect_revoke_service('33333333-3333-4333-8333-333333333351', 'cccccccc-0000-4000-8000-000000005101', (select tok from leases where t = '33333333-3333-4333-8333-333333333351'), null);
select is((select count(*)::int from public.tool_credentials where tenant_id = '33333333-3333-4333-8333-333333333351' and not revoked), 0, 'revoke leaves no live credential');
select is((select count(*)::int from public.tool_credential_lookup_service('cccccccc-0000-4000-8000-000000005101') where not revoked), 0, 'and the tool lookup finds none');
select throws_ok($$select public.agent_connect_revoke_service('33333333-3333-4333-8333-333333333351', 'cccccccc-0000-4000-8000-000000005101', gen_random_uuid(), null)$$, '55P03', 'lease_lost', 'revoke needs the live lease');
select throws_ok($$select public.agent_connect_revoke_service('33333333-3333-4333-8333-333333333351', 'dddddddd-0000-4000-8000-000000005101', (select tok from leases where t = '33333333-3333-4333-8333-333333333351'), null)$$, 'P0002', 'not_found', 'revoke only touches this business''s agent');
select is((select count(*)::int from pg_proc p where p.proname = 'agent_connect_revoke_service' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))), 0, 'revoke is not executable by members');

-- ------------------------------------------------------------ the lease fences a stalled first connect
select throws_ok($$select public.agent_connect_service('44444444-4444-4444-8444-444444444451', 'dddddddd-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_d', '+15555105020', repeat('f', 64), null, gen_random_uuid())$$,
  '55P03', 'lease_lost', 'a token that is not the live lease is refused');
select throws_ok($$select public.agent_connect_service('44444444-4444-4444-8444-444444444451', 'dddddddd-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_d', '+15555105020', repeat('f', 64), null, null)$$,
  '55P03', 'lease_lost', 'no token at all is refused');
-- The first connect stalls, its lease runs out and a second admin takes it: the first can no longer finish.
create temp table first_token (tok uuid);
grant all on first_token to public;
insert into first_token select tok from leases where t = '44444444-4444-4444-8444-444444444451';
update public.job_leases set until = now() - interval '1 second' where name = 'agent-connect:44444444-4444-4444-8444-444444444451';
select throws_ok($$select public.agent_connect_service('44444444-4444-4444-8444-444444444451', 'dddddddd-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_d', '+15555105020', repeat('f', 64), null, (select tok from first_token))$$,
  '55P03', 'lease_lost', 'an expired lease is refused');
select isnt(public.job_lease_acquire_service('agent-connect:44444444-4444-4444-8444-444444444451', 60), null, 'a second admin takes the lease');
select throws_ok($$select public.agent_connect_service('44444444-4444-4444-8444-444444444451', 'dddddddd-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_d', '+15555105020', repeat('f', 64), null, (select tok from first_token))$$,
  '55P03', 'lease_lost', 'the stalled first connect cannot finish after the second took the lease');
select is((select count(*)::int from public.tool_credentials where tenant_id = '44444444-4444-4444-8444-444444444451' and secret_hash = repeat('f', 64)), 0, 'and it stored nothing');

-- ------------------------------------------------------------ an unlinked row that already holds a forwarding number is reused (finding 6)
truncate answer;
insert into answer select public.agent_connect_service('55555555-5555-4555-8555-555555555551', 'eeeeeeee-0000-4000-8000-000000005101', 'proj_id_9f2c', 'main', 'agent_phonic_e', '+15555105041', repeat('1', 64), null, (select tok from leases where t = '55555555-5555-4555-8555-555555555551'));
select is((select count(*)::int from public.phone_numbers where tenant_id = '55555555-5555-4555-8555-555555555551'), 1, 'the same number the business already had works and makes no second row');
select is((select public_number || '|' || forwarding_did || '|' || agent_id::text from public.phone_numbers where tenant_id = '55555555-5555-4555-8555-555555555551'), '+15555105040|+15555105041|eeeeeeee-0000-4000-8000-000000005101', 'it is linked to the agent');

-- ------------------------------------------------------------ a disabled agent's credential is reported revoked
reset role;
update public.agents set status = 'disabled' where id = 'eeeeeeee-0000-4000-8000-000000005101';
set local role service_role;
select is((select revoked from public.tool_credential_lookup_service('eeeeeeee-0000-4000-8000-000000005101')), true, 'tool calls to a disabled agent are refused');
reset role;
update public.agents set status = 'active' where id = 'eeeeeeee-0000-4000-8000-000000005101';
set local role service_role;
select is((select revoked from public.tool_credential_lookup_service('eeeeeeee-0000-4000-8000-000000005101')), false, 'and accepted again once it is back on');
reset role;

select * from finish();
rollback;
